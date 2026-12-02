import { api, retry } from "./api";
import { dateMs, DAY, signature } from "./analysis/cohorts";
import { classify } from "./analysis/taxonomy";
import { aggregate } from "./analysis/aggregation";
import { contributionRequestDays } from "./analysis/timeZone";
import i18n, { isMessage, translateMessage } from "./i18n";
import {
  type Account,
  type Edit,
  type Project,
  type Session,
  type Task,
  type Taxonomy,
} from "./types";
interface LocalInfo {
  merged?: { wiki: string; editcount: number; groups?: string[] }[];
  groups?: string[];
}
interface NamespaceResult {
  project: Project;
  namespaces: Session["namespaces"][string];
}
interface MWPage {
  contributions: Edit[];
  cursor: string | null;
  unavailable?: number;
}
interface XTEdit {
  username: string;
  project: string;
  rev_id: number;
  timestamp: string;
  namespace: number;
  page_title: string;
}
export interface CollectionPreparation {
  done: number;
  total: number;
}
type Publish = (s: Session, preparation: CollectionPreparation | null) => void;
export class Collector {
  paused = false;
  stopped = false;
  controller = new AbortController();
  preparation: CollectionPreparation | null = null;
  private editKeys: Map<string, Edit>;
  constructor(
    public session: Session,
    private publish: Publish,
  ) {
    this.editKeys = new Map(
      session.edits.map((e) => [e.project + ":" + e.revision, e]),
    );
  }
  emit() {
    this.publish(
      {
        ...this.session,
        cohort: this.session.cohort.map((a) => ({ ...a })),
        edits: [...this.session.edits],
        queue: [...this.session.queue],
        namespaces: { ...this.session.namespaces },
        diagnostics: [...this.session.diagnostics],
      },
      this.preparation ? { ...this.preparation } : null,
    );
  }
  pause() {
    this.paused = true;
    this.emit();
  }
  resume() {
    this.paused = false;
    this.emit();
  }
  stop() {
    this.stopped = true;
    this.controller.abort();
    this.session.stage = 4;
    this.emit();
  }
  async gate() {
    while (this.paused && !this.stopped)
      await new Promise((r) => setTimeout(r, 100));
    if (this.stopped) throw new DOMException("", "AbortError");
  }
  async call<T>(
    path: string,
    body?: unknown,
    accounts: string[] = [],
  ): Promise<T> {
    await this.gate();
    return retry(
      async () => {
        await this.gate();
        return api<T>(path, body, this.controller.signal);
      },
      () => {
        this.session.cohort
          .filter((a) => accounts.includes(a.username))
          .forEach((a) => (a.technical = "retrying"));
        this.emit();
      },
      this.controller.signal,
    );
  }
  async metadata() {
    if (!this.session.catalog.length)
      this.session.catalog = await this.call<Project[]>("projects");
    if (!this.session.taxonomy)
      this.session.taxonomy = await this.call<Taxonomy>("taxonomy");
  }
  async qualify() {
    for (let offset = 0; offset < this.session.cohort.length; offset += 50) {
      await this.gate();
      const group = this.session.cohort
        .slice(offset, offset + 50)
        .filter((a) => !a.qualified);
      if (!group.length) continue;
      try {
        const result = await this.call<Partial<Account>[]>("qualify", {
          usernames: group.map((a) => a.username),
        });
        group.forEach((a) => {
          const remote = result.find((r) => r.username === a.username);
          if (remote) {
            const botPreviouslyKnown = a.bot;
            Object.assign(a, remote, { qualified: true });
            if (a.signup) {
              a.registration = a.signup.timestamp;
              // CentralAuth dates from historical unification can be later.
              // A significantly earlier global date indicates an old account.
              if (
                remote.registration &&
                Date.parse(remote.registration) <
                  Date.parse(a.signup.timestamp) - 60000
              ) {
                a.included = false;
                a.exclusion_reason = i18n.t("newAccounts.existingGlobal");
              }
            }
            a.warnings = a.warnings.filter(
              (warning) => !isMessage(warning, "unqualified"),
            );
            if (a.exists === false || (a.bot && !botPreviouslyKnown)) {
              a.included = false;
              a.exclusion_reason = i18n.t(a.bot ? "bot" : "missing");
            }
          } else {
            a.qualified = false;
            a.warnings = [i18n.t("unqualified")];
          }
        });
      } catch (error) {
        if (this.stopped) throw error;
        group.forEach((a) => {
          a.warnings = [i18n.t("unqualified")];
        });
      }
      this.emit();
    }
  }
  async local(name: string): Promise<string[]> {
    const info = await this.call<LocalInfo>(
      "local-accounts",
      { usernames: [name] },
      [name],
    );
    const a = this.session.cohort.find((a) => a.username === name)!;
    if (!a.bot && info.merged?.some((w) => w.groups?.includes("bot"))) {
      a.bot = true;
      a.included = false;
      a.exclusion_reason = i18n.t("bot");
    }
    return (info.merged ?? [])
      .filter((w) => w.editcount > 0)
      .map((w) => w.wiki);
  }
  async prepare(recollect = false) {
    await this.metadata();
    const p = this.session.params;
    const sameScope =
      this.session.collection_signature === signature(p) &&
      this.session.deleted_collection_version === 1;
    if (!sameScope) {
      // The coverage flags belong to the previous dates/projects, including
      // accounts currently outside the selection that may be included later.
      this.session.cohort.forEach((a) => {
        a.pre_complete = false;
        a.post_complete = false;
        a.technical = "pending";
      });
    }
    const retained = aggregate(this.session)
      .rows.filter((row) => row.included)
      .map((row) => row.account);
    const names = new Set(retained.map((a) => a.username));
    const resumed =
      sameScope && !recollect
        ? this.session.queue
            .map((task) => ({
              ...task,
              usernames: task.usernames.filter((name) => names.has(name)),
            }))
            .filter((task) => task.usernames.length)
        : [];
    const queued = new Set(resumed.flatMap((task) => task.usernames));
    const tasks: Task[] = [];
    const chosen = p.scope === "origin" ? p.origins : p.projects;
    this.preparation = { done: 0, total: retained.length };
    this.emit();
    for (const [index, a] of retained.entries()) {
      this.preparation = { done: index, total: retained.length };
      if (
        (sameScope &&
          a.pre_complete &&
          a.post_complete &&
          a.deleted_complete === true &&
          a.deleted_classified === true) ||
        queued.has(a.username)
      )
        continue;
      if (!a.qualified || a.exists !== true) {
        a.technical = "failed";
        continue;
      }
      a.warnings = [];
      a.providers = [];
      a.pre_complete = false;
      a.post_complete = false;
      a.deleted_complete = true;
      a.deleted_classified = true;
      a.technical = "pending";
      if (p.scope === "all" && !p.observation) {
        tasks.push({
          provider: "xtools",
          usernames: [a.username],
          attempts: 0,
        });
        try {
          const locals = await this.local(a.username);
          if (!a.included) {
            tasks.pop();
            continue;
          }
          for (const project of locals.filter((id) =>
            this.session.catalog.some(
              (w) => w.id === id && w.family === "wikipedia",
            ),
          ))
            tasks.push({
              provider: "deleted",
              usernames: [a.username],
              project,
              attempts: 0,
            });
        } catch (error) {
          if (this.stopped) throw error;
          a.deleted_complete = false;
        }
        continue;
      }
      try {
        a.technical = "running";
        const locals = await this.local(a.username);
        if (!a.included) continue;
        a.technical = "pending";
        const targets = p.observation
          ? locals.filter(
              (id) =>
                this.session.catalog.some((w) => w.id === id) &&
                (p.scope === "all" || chosen.includes(id)),
            )
          : [...new Set([...locals, ...chosen])];
        for (const project of targets)
          tasks.push({
            provider: "mediawiki",
            usernames: [a.username],
            project,
            attempts: 0,
            ...(!p.observation && !chosen.includes(project)
              ? { end: p.end }
              : {}),
          });
        for (const project of targets.filter((id) =>
          this.session.catalog.some(
            (w) => w.id === id && w.family === "wikipedia",
          ),
        ))
          tasks.push({
            provider: "deleted",
            usernames: [a.username],
            project,
            attempts: 0,
            ...(!p.observation && !chosen.includes(project)
              ? { end: p.end }
              : {}),
          });
        if (
          p.observation ? !targets.length : !locals.length && !chosen.length
        ) {
          a.pre_complete = true;
          a.post_complete = true;
          a.technical = "completed_primary";
        }
      } catch (error) {
        if (this.stopped) throw error;
        a.technical = "failed";
        a.warnings.push(i18n.t("partial"));
      }
    }
    // Batch up to 50 accounts on the same wiki and time interval. Global calls remain sequential.
    const batches: Task[] = [];
    for (const task of tasks) {
      const batch = batches.find(
        (b) =>
          b.provider === "mediawiki" &&
          task.provider === "mediawiki" &&
          b.project === task.project &&
          b.end === task.end &&
          b.usernames.length < 50,
      );
      if (batch) batch.usernames.push(...task.usernames);
      else batches.push(task);
    }
    // Keep resumed cursors separate from fresh batches: new accounts must
    // start at the beginning rather than inherit another account's cursor.
    this.session.queue = [...resumed, ...batches];
    this.session.collection_signature = signature(p);
    this.session.collection_params = structuredClone(p);
    this.session.deleted_collection_version = 1;
    this.session.generated_at = new Date().toISOString();
    this.preparation = null;
    this.emit();
  }
  async namespaces(project: string) {
    if (!this.session.namespaces[project]) {
      const result = await this.call<NamespaceResult>(
        "namespaces/" + encodeURIComponent(project),
      );
      this.session.namespaces[project] = result.namespaces;
      // Raw contributions survive metadata failures. Reclassify them when
      // metadata becomes available, including rows restored from an archive.
      for (const edit of this.session.edits)
        if (edit.project === project)
          edit.category = classify(this.session, project, edit.namespace);
    }
    const warning = i18n.t("collectionNamespaceUnavailable", {
      project: this.session.catalog.find((wiki) => wiki.id === project)!.domain,
    });
    for (const account of this.session.cohort) {
      if (
        !account.warnings.some(
          (existing) => translateMessage(existing) === warning,
        )
      )
        continue;
      account.warnings = account.warnings.filter(
        (existing) => translateMessage(existing) !== warning,
      );
      // Shared metadata can also finish an earlier account whose revision
      // pages were already complete. Outstanding retrieval still blocks it.
      if (
        !account.warnings.length &&
        account.technical === "partial" &&
        !this.session.queue.some((task) =>
          task.usernames.includes(account.username),
        )
      ) {
        account.pre_complete = true;
        account.post_complete = true;
        account.technical = account.providers.includes("fallback")
          ? "completed_fallback"
          : "completed_primary";
      }
    }
  }
  add(edits: Edit[]) {
    for (const e of edits) {
      const key = e.project + ":" + e.revision;
      if (!this.editKeys.has(key)) {
        e.category = classify(this.session, e.project, e.namespace);
        this.session.edits.push(e);
        this.editKeys.set(key, e);
      } else {
        const previous = this.editKeys.get(key)!;
        // A saved revision may since have been deleted or restored.
        if (e.deleted_page || previous.deleted_page) Object.assign(previous, e);
      }
    }
  }
  async classifyProjects(edits: Edit[], accounts: Account[]) {
    for (const project of new Set(edits.map((edit) => edit.project))) {
      if (
        this.session.params.observation &&
        this.session.catalog.find((w) => w.id === project)?.family !==
          "wikipedia"
      )
        continue;
      const warning = i18n.t("collectionNamespaceUnavailable", {
        project: this.session.catalog.find((wiki) => wiki.id === project)!
          .domain,
      });
      try {
        await this.namespaces(project);
      } catch (error) {
        if (this.stopped) throw error;
        accounts
          .filter((account) =>
            edits.some(
              (edit) =>
                edit.project === project && edit.username === account.username,
            ),
          )
          .forEach((account) => {
            if (
              !account.warnings.some(
                (existing) => translateMessage(existing) === warning,
              )
            )
              account.warnings.push(warning);
          });
      }
    }
  }
  complete(task: Task) {
    for (const name of task.usernames) {
      const a = this.session.cohort.find((a) => a.username === name)!;
      const outstanding = this.session.queue.some((t) =>
        t.usernames.includes(name),
      );
      if (!outstanding) {
        a.pre_complete = !a.warnings.length;
        a.post_complete = !a.warnings.length;
        a.technical = a.warnings.length
          ? this.session.edits.some((e) => e.username === name)
            ? "partial"
            : "failed"
          : a.providers.includes("fallback")
            ? "completed_fallback"
            : "completed_primary";
      } else a.technical = "pending";
    }
  }
  async run() {
    const p = this.session.params;
    const start = p.observation
      ? p.observation.mode === "period"
        ? p.observation.start
        : this.session.new_accounts!.start
      : new Date(dateMs(p.start) - p.pre_days * DAY).toISOString().slice(0, 10);
    try {
      while (this.session.queue.length && !this.stopped) {
        await this.gate();
        const task = this.session.queue[0];
        const accounts = this.session.cohort.filter((a) =>
          task.usernames.includes(a.username),
        );
        accounts.forEach((a) => (a.technical = "running"));
        this.emit();
        try {
          let cursor: string | null = null;
          const interval = contributionRequestDays(
            start,
            task.end ?? p.reference,
            this.session.new_accounts?.time_zone ?? "UTC",
          );
          if (
            task.provider === "deleted" ||
            task.provider === "deleted_creations"
          ) {
            const body = {
              usernames: task.usernames,
              project: task.project,
              ...interval,
              cursor: task.cursor,
              interactive: true,
            };
            if (task.provider === "deleted") {
              const page = await this.call<MWPage>(
                "deleted-contributions",
                body,
                task.usernames,
              );
              this.add(page.contributions);
              await this.classifyProjects(page.contributions, accounts);
              if (page.unavailable)
                accounts.forEach((a) => {
                  a.deleted_complete = false;
                });
              if (
                page.contributions.length &&
                !this.session.queue.some(
                  (t) =>
                    t.provider === "deleted_creations" &&
                    t.project === task.project &&
                    t.usernames[0] === task.usernames[0],
                )
              ) {
                this.session.queue.push({
                  provider: "deleted_creations",
                  project: task.project,
                  usernames: task.usernames,
                  attempts: 0,
                  end: task.end,
                  creation_ids: [],
                });
              }
              cursor = page.cursor;
            } else {
              const page = await this.call<{
                revisions: number[];
                cursor: string | null;
              }>("deleted-creations", body, task.usernames);
              task.creation_ids = [
                ...new Set([...(task.creation_ids ?? []), ...page.revisions]),
              ];
              cursor = page.cursor;
              if (!cursor) {
                const ids = new Set(task.creation_ids);
                for (const edit of this.session.edits)
                  if (
                    edit.deleted_page &&
                    edit.project === task.project &&
                    edit.username === task.usernames[0] &&
                    dateMs(edit.timestamp) >= dateMs(interval.start) &&
                    dateMs(edit.timestamp) <= dateMs(interval.end)
                  )
                    edit.new_page = ids.has(edit.revision);
              }
            }
          } else if (task.provider === "mediawiki") {
            const page = await this.call<MWPage>(
              "contributions",
              {
                usernames: task.usernames,
                project: task.project,
                ...interval,
                cursor: task.cursor,
                interactive: true,
              },
              task.usernames,
            );
            this.add(page.contributions);
            await this.classifyProjects(page.contributions, accounts);
            cursor = page.cursor;
          } else {
            const page = await this.call<{
              rows: XTEdit[];
              cursor: string | null;
            }>(
              "global-contributions",
              {
                username: task.usernames[0],
                start,
                end: p.reference,
                cursor: task.cursor,
              },
              task.usernames,
            );
            const edits: Edit[] = [];
            for (const row of page.rows) {
              const wiki = this.session.catalog.find(
                (w) => w.domain === row.project || w.id === row.project,
              );
              if (!wiki) {
                accounts.forEach((a) => {
                  if (!a.warnings.includes(row.project))
                    a.warnings.push(row.project);
                });
                continue;
              }
              edits.push({
                username: row.username ?? task.usernames[0],
                project: wiki.id,
                revision: row.rev_id,
                timestamp: row.timestamp,
                namespace: row.namespace,
                title: row.page_title,
                category: "OTHER",
                automation: "unknown",
                tags: [],
                provider: "xtools",
                deleted_page: false,
              });
            }
            this.add(edits);
            await this.classifyProjects(edits, accounts);
            cursor = page.cursor;
          }
          accounts.forEach((a) => {
            const provider = task.fallback ? "fallback" : task.provider;
            if (!a.providers.includes(provider)) a.providers.push(provider);
          });
          if (cursor && cursor === task.cursor) throw new Error("pagination");
          if (cursor) {
            task.cursor = cursor;
            task.attempts = 0;
          } else {
            this.session.queue.shift();
            this.complete(task);
          }
        } catch {
          if (this.stopped) break;
          this.session.queue.shift();
          if (task.provider === "xtools") {
            try {
              const locals = await this.local(task.usernames[0]);
              if (
                !locals.every((id) =>
                  this.session.catalog.some((w) => w.id === id),
                )
              )
                accounts.forEach((a) => a.warnings.push(i18n.t("partial")));
              for (const project of (accounts.every((a) => a.included)
                ? locals
                : []
              ).filter((id) => this.session.catalog.some((w) => w.id === id)))
                this.session.queue.push({
                  provider: "mediawiki",
                  usernames: task.usernames,
                  project,
                  fallback: true,
                  attempts: 0,
                });
              accounts.forEach((a) => {
                if (!a.providers.includes("fallback"))
                  a.providers.push("fallback");
              });
              this.complete(task);
            } catch {
              accounts.forEach((a) => {
                a.warnings.push(i18n.t("partial"));
              });
              this.complete(task);
            }
          } else if (
            task.provider === "deleted" ||
            task.provider === "deleted_creations"
          ) {
            accounts.forEach((a) => {
              if (task.provider === "deleted") a.deleted_complete = false;
              else a.deleted_classified = false;
            });
            this.complete(task);
          } else {
            accounts.forEach((a) => a.warnings.push(i18n.t("partial")));
            this.complete(task);
          }
        }
        this.emit();
      }
      if (!this.stopped) {
        this.session.stage = 4;
        this.emit();
      }
    } catch (error) {
      if (!this.stopped) throw error;
    }
  }
}
