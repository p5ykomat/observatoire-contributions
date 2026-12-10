import { Fragment, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  analyzeFollowup,
  wikipediaLanguage,
  type FollowupResult,
} from "../analysis/followup";
import { exportCSV, exportJSON, exportPDF, exportCohort } from "../exports";
import { resultNotices } from "../analysis/resultNotices";
import { isMessage, translateMessage } from "../i18n";
import { CATEGORIES, type FollowupQuestion, type Session } from "../types";
import { contributionLinks } from "../analysis/contributionLinks";
import { Chart } from "./Chart";
import { ObservationSettings } from "./ObservationSettings";
import { registrationSummary } from "../analysis/registrationSummary";
import type { Params } from "../types";
import type { ArticleTopics, ArticleStatus } from "../types";
import { ContributionAnalysis } from "./ContributionAnalysis";
import { ContributionCalendar } from "./ContributionCalendar";
import { KeyFigures } from "./KeyFigures";
import { LinguaLibre } from "./LinguaLibre";
import { observedContributions, projectActivity } from "../analysis/activity";
import { wikipediaActivity } from "../analysis/articleTopics";
import { localDay, todayIn } from "../analysis/timeZone";

export function Results({
  session,
  toggle,
  setQuestion,
  setParams,
  recollect,
  saveTopics,
  saveArticleStatus,
}: {
  session: Session;
  toggle: (name: string) => void;
  setQuestion: (question: FollowupQuestion) => void;
  setParams: (params: Partial<Params>) => void;
  recollect: () => void;
  saveArticleStatus: (cache: Record<string, ArticleStatus>) => void;
  saveTopics: (
    cache: Record<string, ArticleTopics>,
    kind: "creation" | "modification" | "both",
  ) => void;
}) {
  const { t, i18n } = useTranslation();
  const [nominative, setNominative] = useState(false);
  const [search, setSearch] = useState("");
  const [languageSearch, setLanguageSearch] = useState("");
  const [view, setView] = useState("contributing");
  const [page, setPage] = useState(0);
  const [detail, setDetail] = useState<string | null>(null);
  const [sort, setSort] = useState("contributions_desc");
  const r = useMemo(() => analyzeFollowup(session), [session]);
  const q = r.question;
  const currentDay = todayIn(r.timeZone);
  const contributions = useMemo(() => observedContributions(r), [r]);
  const wikipedia = useMemo(() => wikipediaActivity(r, session), [r, session]);
  const notices = resultNotices(session, r);
  const needsArchives =
    r.projects.some((p) => p.family === "wikipedia") &&
    q.wikipedia_categories.includes("CONTENT") &&
    (q.include_deleted_creations || q.include_deleted_modifications);
  const needsCollection =
    r.valid &&
    r.enabled &&
    r.n > 0 &&
    (!r.collection.current ||
      !r.scopeCovered ||
      (r.collectedUntil ?? "") < (r.end! < currentDay ? r.end! : currentDay) ||
      r.collection.completed < r.n ||
      (needsArchives &&
        (!r.deleted.collected || r.deleted.incomplete.length > 0)));
  const change = (patch: Partial<FollowupQuestion>) =>
    setQuestion({ ...q, ...patch });
  const families = [...new Set(session.catalog.map((p) => p.family))].sort();
  const languages = [
    ...new Set(
      session.catalog
        .filter((p) => p.family === "wikipedia")
        .map(wikipediaLanguage),
    ),
  ].sort();
  const familyName = (family: string) =>
    t("fup.families." + family, { defaultValue: family });
  const languageName = (code: string) => {
    try {
      return (
        new Intl.DisplayNames([i18n.resolvedLanguage ?? "fr"], {
          type: "language",
        }).of(code) +
        " (" +
        code +
        ")"
      );
    } catch {
      return code;
    }
  };
  const switchItem = (values: string[], value: string, all: string[]) => {
    const list = values.includes("*") ? all : values;
    return list.includes(value)
      ? list.filter((item) => item !== value)
      : [...list, value];
  };
  const familyCheck = (family: string) => (
    <label className="check" key={family}>
      <input
        type="checkbox"
        checked={q.families.includes("*") || q.families.includes(family)}
        onChange={() =>
          change({ families: switchItem(q.families, family, families) })
        }
      />
      {familyName(family)}
    </label>
  );
  const languageCheck = (code: string) => (
    <label className="check" key={code}>
      <input
        type="checkbox"
        checked={
          q.wikipedia_languages.includes("*") ||
          q.wikipedia_languages.includes(code)
        }
        onChange={() =>
          change({
            wikipedia_languages: switchItem(
              q.wikipedia_languages,
              code,
              languages,
            ),
          })
        }
      />
      {languageName(code)}
    </label>
  );
  const filtered = r.rows
    .filter(
      (row) =>
        (view === "all" || (row.included && row.outcome === "contributing")) &&
        row.account.username
          .toLocaleLowerCase()
          .includes(search.toLocaleLowerCase()),
    )
    .sort((a, b) => {
      const name = a.account.username.localeCompare(
        b.account.username,
        i18n.resolvedLanguage,
      );
      if (sort.startsWith("username"))
        return sort.endsWith("desc") ? -name : name;
      if (sort.startsWith("contributions"))
        return (
          (sort.endsWith("desc")
            ? b.edits.length - a.edits.length
            : a.edits.length - b.edits.length) || name
        );
      if (!a.last || !b.last) return a.last ? -1 : b.last ? 1 : name;
      return (
        (sort === "last_desc"
          ? b.last.localeCompare(a.last)
          : a.last.localeCompare(b.last)) || name
      );
    });
  function sortColumn(column: "username" | "contributions" | "last") {
    setSort((previous) =>
      previous === column + "_desc"
        ? column + "_asc"
        : previous === column + "_asc"
          ? column + "_desc"
          : column + (column === "username" ? "_asc" : "_desc"),
    );
    setPage(0);
  }
  function sortHeading(
    column: "username" | "contributions" | "last",
    label: string,
  ) {
    const active = sort.startsWith(column + "_");
    return (
      <th
        className="sortable-column"
        scope="col"
        key={column}
        aria-sort={
          active ? (sort.endsWith("desc") ? "descending" : "ascending") : "none"
        }
      >
        <button
          className="column-sort"
          type="button"
          onClick={() => sortColumn(column)}
          aria-label={t("contributorSort.by", { column: label })}
        >
          {label}
          <span aria-hidden="true">
            {active ? (sort.endsWith("desc") ? "↓" : "↑") : "↕"}
          </span>
        </button>
      </th>
    );
  }
  const totalPages = Math.max(1, Math.ceil(filtered.length / 25));
  const currentPage = Math.min(page, totalPages - 1);
  const outcome = (row: FollowupResult["rows"][number]) =>
    !row.included ? t("fup.excluded") : t("fup." + row.outcome);
  const format = (value: number) => value.toLocaleString(i18n.resolvedLanguage);
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">{t("steps.3")}</p>
          <h1>{session.params.title || t("app")}</h1>
          <p>
            {session.new_accounts ? (
              <>
                {t("newAccounts.cohortDates", session.new_accounts)}{" "}
                {t("newAccounts.analysisTimeZone", { timeZone: r.timeZone })}
              </>
            ) : (
              <>
                {session.params.start} → {session.params.end} · {t("reference")}{" "}
                : {session.params.reference}
              </>
            )}
          </p>
        </div>
        <button onClick={() => exportJSON(session)}>{t("json")}</button>
      </div>
      {session.event_registration && (
        <p className="notice">
          {t("eventRegistration.resultSource")}{" "}
          <a
            href={session.event_registration.url}
            target="_blank"
            rel="noreferrer"
          >
            {session.event_registration.title}
          </a>
        </p>
      )}
      {r.projects.some((project) => project.family === "wikipedia") && (
        <section
          className="panel deleted-controls"
          aria-labelledby="deleted-controls-title"
        >
          <h2 id="deleted-controls-title">{t("deleted.title")}</h2>
          <p>{t("deleted.scope")}</p>
          <p className="hint">{t("deleted.dateHelp")}</p>
          <label className="check">
            <input
              type="checkbox"
              checked={q.include_deleted_creations !== false}
              onChange={(event) =>
                change({ include_deleted_creations: event.target.checked })
              }
            />
            {t("deleted.includeCreations")}
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={q.include_deleted_modifications !== false}
              onChange={(event) =>
                change({
                  include_deleted_modifications: event.target.checked,
                })
              }
            />
            {t("deleted.includeModifications")}
          </label>
          <p className="hint">{t("deleted.help")}</p>
          {r.deleted.collected ? (
            <>
              <p role="status">
                {t("deleted.counts", {
                  creations: r.deleted.creations,
                  modifications: r.deleted.modifications,
                })}
              </p>
              {r.deleted.unknown > 0 && (
                <p className="hint">
                  {t("deleted.unknown", { count: r.deleted.unknown })}
                </p>
              )}
              {r.deleted.incomplete.length > 0 && (
                <div className="notice" role="status">
                  <p>
                    {t("deleted.incomplete", {
                      count: r.deleted.incomplete.length,
                    })}
                  </p>
                  <details>
                    <summary>{t("fup.affectedAccounts")}</summary>
                    <ul>
                      {r.deleted.incomplete.map((name) => (
                        <li key={name}>{name}</li>
                      ))}
                    </ul>
                  </details>
                </div>
              )}
              {r.deleted.unclassified.length > 0 && r.deleted.unknown > 0 && (
                <p className="hint">{t("deleted.classificationIncomplete")}</p>
              )}
            </>
          ) : (
            <div className="notice">
              <p>{t("deleted.oldArchive")}</p>
            </div>
          )}
        </section>
      )}
      <section
        className="panel followup-question"
        aria-labelledby="question-title"
      >
        <h2 id="question-title">
          {t(session.new_accounts ? "newAccounts.resultTitle" : "fup.title")}
        </h2>
        <p className="results-exploration-help">{t("activity.explore")}</p>
        <details className="results-settings">
          <summary>{t("activity.settings")}</summary>
          {session.new_accounts ? (
            <ObservationSettings
              session={session}
              change={setParams}
              question={setQuestion}
            />
          ) : (
            <>
              <p>{t("fup.help")}</p>
              <fieldset>
                <legend>{t("fup.deadline")}</legend>
                <div className="actions deadline-buttons">
                  {([30, 60, 90, 120, 365, "today"] as const).map((days) => (
                    <button
                      key={days}
                      aria-pressed={q.days === days}
                      onClick={() => change({ days })}
                    >
                      {days === "today"
                        ? t("fup.today")
                        : t("dayAfter", { day: days })}
                    </button>
                  ))}
                </div>
                <p className="hint" id="deadline-help">
                  {t("fup.deadlineHelp")}
                </p>
                <label className="custom-days">
                  {t("fup.customDays")}
                  <input
                    type="number"
                    min={1}
                    max={36500}
                    aria-describedby="deadline-help"
                    value={q.days === "today" ? "" : q.days}
                    onChange={(e) => change({ days: Number(e.target.value) })}
                  />
                </label>
              </fieldset>
              <p className="query-period" role="status">
                {r.valid
                  ? t("fup.interval", {
                      start: r.start!,
                      end: r.end!,
                      timeZone: r.timeZone,
                    })
                  : t("fup.invalid")}
              </p>
              <div className="settings-grid">
                <fieldset>
                  <legend>{t("fup.projects")}</legend>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={q.families.includes("*")}
                      onChange={(e) =>
                        change({ families: e.target.checked ? ["*"] : [] })
                      }
                    />
                    {t("fup.allFamilies")}
                  </label>
                  <div className="checks">
                    {["wikipedia", "commons", "wikidata"]
                      .filter((f) => families.includes(f))
                      .map(familyCheck)}
                  </div>
                  <details>
                    <summary>{t("fup.otherProjects")}</summary>
                    <div className="checks">
                      {families
                        .filter(
                          (f) =>
                            !["wikipedia", "commons", "wikidata"].includes(f),
                        )
                        .map(familyCheck)}
                    </div>
                  </details>
                  <p className="hint">{t("fup.projectHelp")}</p>
                </fieldset>
                {(q.families.includes("*") ||
                  q.families.includes("wikipedia")) && (
                  <fieldset>
                    <legend>{t("fup.languages")}</legend>
                    <div className="checks">
                      {["fr", "en"]
                        .filter((code) => languages.includes(code))
                        .map(languageCheck)}
                    </div>
                    <details>
                      <summary>{t("fup.otherLanguages")}</summary>
                      <p className="hint">{t("fup.languageHelp")}</p>
                      <label>
                        {t("fup.languageSearch")}
                        <input
                          value={languageSearch}
                          onChange={(e) => setLanguageSearch(e.target.value)}
                        />
                      </label>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={q.wikipedia_languages.includes("*")}
                          onChange={(e) =>
                            change({
                              wikipedia_languages: e.target.checked
                                ? ["*"]
                                : ["fr", "en"],
                            })
                          }
                        />
                        {t("fup.allLanguages")}
                      </label>
                      <div className="checks language-list">
                        {languages
                          .filter(
                            (code) =>
                              !["fr", "en"].includes(code) &&
                              languageName(code)
                                .toLocaleLowerCase()
                                .includes(languageSearch.toLocaleLowerCase()),
                          )
                          .map(languageCheck)}
                      </div>
                    </details>
                  </fieldset>
                )}
              </div>
              {(q.families.includes("*") ||
                q.families.includes("wikipedia")) && (
                <details className="wiki-categories">
                  <summary>{t("fup.wikipediaCategories")}</summary>
                  <p>{t("fup.categoriesHelp")}</p>
                  <div className="checks">
                    {CATEGORIES.filter(
                      (category) =>
                        !["STRUCTURED_DATA", "MEDIA"].includes(category),
                    ).map((category) => (
                      <label key={category}>
                        <input
                          type="checkbox"
                          checked={q.wikipedia_categories.includes(category)}
                          onChange={() =>
                            change({
                              wikipedia_categories:
                                q.wikipedia_categories.includes(category)
                                  ? q.wikipedia_categories.filter(
                                      (c) => c !== category,
                                    )
                                  : [...q.wikipedia_categories, category],
                            })
                          }
                        />
                        <span>
                          {t("category." + category)}
                          <small className="category-example">
                            {t("categoryExamples." + category)}
                          </small>
                        </span>
                      </label>
                    ))}
                  </div>
                </details>
              )}
              <p className="hint">{t("fup.otherCategories")}</p>
            </>
          )}
        </details>
      </section>
      {!r.valid && <p className="notice">{t("fup.invalid")}</p>}
      {!r.enabled && <p className="notice">{t("fup.noProjects")}</p>}
      {notices.map((notice) => (
        <div
          key={notice.key}
          className={notice.error ? "error" : "notice"}
          role={notice.error ? "alert" : "status"}
        >
          <p>{t(notice.key, notice.values)}</p>
          {notice.accounts.length > 0 && (
            <details>
              <summary>{t("fup.affectedAccounts")}</summary>
              <ul>
                {notice.accounts.map((name) => (
                  <li key={name}>
                    {name}
                    {session.cohort
                      .find((account) => account.username === name)
                      ?.warnings.filter(
                        (warning) =>
                          !isMessage(warning, "partial") &&
                          !isMessage(warning, "fallback"),
                      )
                      .map((warning) => (
                        <small className="category-example" key={warning}>
                          {translateMessage(warning)}
                        </small>
                      ))}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      ))}
      {needsCollection && (
        <div className="notice collection-action">
          <p>
            {t("activity.collectPeriod", {
              start: r.start!,
              end: r.end!,
              timeZone: r.timeZone,
            })}
          </p>
          <button onClick={recollect}>{t("fup.recollect")}</button>
        </div>
      )}
      {r.n === 0 ? (
        <p role="status" className="notice">
          {t("noParticipantsResults")}
        </p>
      ) : null}
      <p className="collection-summary">
        {t("resultsCoverage", {
          retained: r.n,
          complete: r.collection.completed,
          pending: r.n - r.collection.completed,
        })}
      </p>
      <div className="kpis">
        {[
          [t(session.new_accounts ? "newAccounts.retained" : "retained"), r.n],
          [t("fup.contributing"), r.active],
          [t("fup.not_contributing"), r.inactive],
          ...(r.unknown > 0 ? [[t("fup.unknown"), r.unknown]] : []),
          [t("totalEdits"), r.totalEdits],
        ].map(([label, value]) => (
          <div key={label}>
            <span>{label}</span>
            <strong>{format(Number(value))}</strong>
          </div>
        ))}
        {r.projects.some((project) => project.family === "wikipedia") &&
          q.wikipedia_categories.includes("CONTENT") && (
            <div className="wikipedia-creation-kpi">
              <span>{t("activity.creationsTitle")}</span>
              <strong>
                {wikipedia.unknownType > 0 ? "≥ " : ""}
                {format(wikipedia.creations)}
              </strong>
              <small className="category-example">
                {t("activity.deletedCreations", {
                  count: wikipedia.deletedCreations,
                })}
              </small>
              <small className="category-example">
                {t("activity.creationsScope")}
              </small>
              {wikipedia.unknownType > 0 && (
                <small className="category-example">
                  {t("activity.creationMinimum")}
                </small>
              )}
            </div>
          )}
      </div>
      {session.new_accounts && (
        <section
          className="panel registration-report"
          aria-labelledby="registration-report-title"
        >
          <h2 id="registration-report-title">{t("newAccounts.reportTitle")}</h2>
          <p>{registrationSummary(session)}</p>
          <p className="hint">{t("newAccounts.reportHelp")}</p>
          {session.new_accounts.unavailable > 0 && (
            <p>
              {t("newAccounts.unavailable", {
                count: session.new_accounts.unavailable,
              })}
            </p>
          )}
        </section>
      )}
      {!session.new_accounts && (
        <p className="notice">
          {r.complete
            ? t("fup.answer", {
                active: r.active,
                total: r.n,
                rate: r.rate!.toLocaleString(i18n.resolvedLanguage, {
                  maximumFractionDigits: 1,
                }),
              })
            : t("fup.minimum", { active: r.active, total: r.n })}
        </p>
      )}
      <div className="charts">
        <Chart
          title={t(
            session.new_accounts
              ? "newAccounts.activityTitle"
              : "fup.activityTitle",
          )}
          description={t(
            session.new_accounts
              ? "newAccounts.activityHelp"
              : "fup.activityHelp",
          )}
          kind="pie"
          countUnit={session.new_accounts ? "accounts" : "participants"}
          percentageBase={r.n}
          points={[
            { label: t("fup.contributing"), value: r.active },
            { label: t("fup.not_contributing"), value: r.inactive },
            ...(r.unknown > 0
              ? [{ label: t("fup.unknown"), value: r.unknown }]
              : []),
          ]}
        />
        <Chart
          title={t(
            session.new_accounts
              ? "newAccounts.projectTitle"
              : "fup.projectTitle",
          )}
          description={t(
            session.new_accounts ? "newAccounts.familyHelp" : "fup.familyHelp",
          )}
          countUnit={session.new_accounts ? "accounts" : "participants"}
          percentageBase={r.n}
          points={r.byFamily.map((f) => ({
            label: familyName(f.family),
            value: f.active,
          }))}
        />
      </div>
      <ContributionAnalysis session={session} result={r} />
      <section className="panel" aria-labelledby="contributor-list-title">
        <details className="contributor-disclosure">
          <summary className="contributors-summary">
            <h2 id="contributor-list-title">{t("detail")}</h2>
            <span>{t("contributorList.count", { count: r.active })}</span>
          </summary>
          <div className="contributor-list-content">
            <p>{t("fup.tableHelp")}</p>
            <label>
              {t("fup.listView")}
              <select
                id="contributor-list-view"
                value={view}
                onChange={(event) => {
                  setView(event.target.value);
                  setPage(0);
                }}
              >
                <option value="contributing">
                  {t("fup.contributorsOnly")}
                </option>
                <option value="all">{t("fup.allAccounts")}</option>
              </select>
            </label>
            <label>
              {t("search")}
              <input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(0);
                }}
              />
            </label>
            <div className="table-scroll">
              <table className="participant-table followup-table">
                <caption>{t("fup.tableCaption")}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t("excludeQuestion")}</th>
                    {sortHeading("username", t("username"))}
                    <th scope="col">{t("fup.outcome")}</th>
                    {sortHeading("contributions", t("contributions"))}
                    {sortHeading("last", t("last"))}
                  </tr>
                </thead>
                <tbody>
                  {filtered
                    .slice(currentPage * 25, currentPage * 25 + 25)
                    .map((row) => (
                      <Fragment key={row.account.username}>
                        <tr>
                          <td data-label={t("excludeQuestion")}>
                            <input
                              type="checkbox"
                              aria-label={t("excludeAccount", {
                                name: row.account.username,
                              })}
                              checked={!row.account.included}
                              onChange={() => {
                                toggle(row.account.username);
                                if (view === "contributing")
                                  document
                                    .getElementById("contributor-list-view")
                                    ?.focus();
                              }}
                            />
                          </td>
                          <td data-label={t("username")}>
                            <button
                              className="link"
                              id={`account-toggle-${encodeURIComponent(row.account.username)}`}
                              aria-expanded={detail === row.account.username}
                              aria-controls={
                                detail === row.account.username
                                  ? `account-detail-${encodeURIComponent(row.account.username)}`
                                  : undefined
                              }
                              onClick={() =>
                                setDetail(
                                  detail === row.account.username
                                    ? null
                                    : row.account.username,
                                )
                              }
                            >
                              {row.account.username}
                            </button>
                          </td>
                          <td data-label={t("fup.outcome")}>
                            <strong>{outcome(row)}</strong>
                            <small className="category-example">
                              {row.projects
                                .map(
                                  (id) =>
                                    session.catalog.find((p) => p.id === id)
                                      ?.domain ?? id,
                                )
                                .join(", ")}
                            </small>
                          </td>
                          <td data-label={t("contributions")}>
                            {format(row.edits.length)}
                          </td>
                          <td data-label={t("last")}>
                            {row.last
                              ? localDay(row.last, r.timeZone)
                              : t("fup.noObserved")}
                          </td>
                        </tr>
                        {detail === row.account.username && (
                          <tr className="contributor-detail-row">
                            <td colSpan={5}>
                              <section
                                className="individual"
                                id={`account-detail-${encodeURIComponent(row.account.username)}`}
                                aria-label={t("fup.accountDetails", {
                                  name: row.account.username,
                                })}
                              >
                                <div className="section-heading">
                                  <h3>{row.account.username}</h3>
                                  <button
                                    onClick={() => {
                                      setDetail(null);
                                      document
                                        .getElementById(
                                          `account-toggle-${encodeURIComponent(row.account.username)}`,
                                        )
                                        ?.focus();
                                    }}
                                  >
                                    {t("close")}
                                  </button>
                                </div>
                                <p>
                                  {outcome(row)} · {format(row.edits.length)}{" "}
                                  {t("contributions")}
                                </p>
                                <h4>{t("fup.publicHistory")}</h4>
                                <p className="hint">
                                  {t("fup.publicHistoryHelp")}
                                </p>
                                <ul className="contribution-links">
                                  {contributionLinks(
                                    session,
                                    row.account.username,
                                  ).map(({ project, href }) => (
                                    <li key={project.id}>
                                      <a
                                        href={href}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                      >
                                        {t("fup.historyOn", {
                                          project: project.domain,
                                        })}
                                      </a>
                                    </li>
                                  ))}
                                </ul>
                                <p>
                                  {t("activity.person", {
                                    name: row.account.username,
                                    count: row.edits.length,
                                    projects: projectActivity(
                                      row.edits,
                                      session.catalog,
                                    )
                                      .map(
                                        (p) =>
                                          `${p.domain} : ${format(p.count)}`,
                                      )
                                      .join(" ; "),
                                  })}
                                </p>
                                {r.start && r.end && (
                                  <ContributionCalendar
                                    edits={row.edits}
                                    start={r.start}
                                    end={r.end}
                                    observedEnd={r.observedEnd ?? r.start}
                                    timeZone={r.timeZone}
                                    complete={row.complete}
                                    catalog={session.catalog}
                                    individual
                                  />
                                )}
                                <h4>{t("fup.periodHistory")}</h4>
                                <p className="hint">{t("timelineLimit")}</p>
                                <ul className="contribution-timeline">
                                  {row.edits
                                    .slice(-100)
                                    .reverse()
                                    .map((edit) => (
                                      <li
                                        key={edit.project + ":" + edit.revision}
                                      >
                                        <time dateTime={edit.timestamp}>
                                          {localDay(edit.timestamp, r.timeZone)}
                                        </time>
                                        <span>
                                          {session.catalog.find(
                                            (project) =>
                                              project.id === edit.project,
                                          )?.domain ?? edit.project}
                                        </span>
                                        <span>
                                          {edit.title}
                                          {edit.deleted_page && (
                                            <small className="category-example">
                                              {t("deleted.revision")}
                                            </small>
                                          )}
                                        </span>
                                      </li>
                                    ))}
                                </ul>
                                {row.edits.length === 0 && (
                                  <p>{t("fup.noObserved")}</p>
                                )}
                              </section>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                </tbody>
              </table>
            </div>
            {filtered.length === 0 && <p role="status">{t("fup.emptyList")}</p>}
            <div className="actions">
              <button
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                {t("previous")}
              </button>
              <span>
                {t("page", { page: currentPage + 1, total: totalPages })}
              </span>
              <button
                disabled={currentPage >= totalPages - 1}
                onClick={() => setPage(currentPage + 1)}
              >
                {t("next")}
              </button>
            </div>
            <p className="hint">{t("fup.renameHelp")}</p>
          </div>
        </details>
      </section>
      {r.enabled && r.projects.some((project) => project.id === "commonswiki") && (
        <LinguaLibre edits={contributions} timeZone={r.timeZone} />
      )}
      {r.start && r.end && (
        <section className="panel" aria-label={t("calendar.title")}>
          <ContributionCalendar
            edits={contributions}
            start={r.start}
            end={r.end}
            observedEnd={r.observedEnd ?? r.start}
            timeZone={r.timeZone}
            complete={r.complete}
            catalog={session.catalog}
          />
        </section>
      )}
      <KeyFigures
        session={session}
        result={r}
        saveArticleStatus={saveArticleStatus}
        saveTopics={saveTopics}
      />
      <section className="panel">
        <h2>{t("exports")}</h2>
        <p>{t("fup.exportHelp")}</p>
        <p className="hint">{t("saveHelp")}</p>
        <div className="actions">
          {session.new_accounts && (
            <button onClick={() => exportCohort(session)}>
              {t("newAccounts.saveCohort")}
            </button>
          )}
          <button onClick={() => exportCSV(session)}>{t("csv")}</button>
          <button onClick={() => exportCSV(session, true)}>
            {t("summary")}
          </button>
          <button onClick={() => exportJSON(session)}>{t("json")}</button>
          <button onClick={() => exportPDF(session, nominative)}>
            {t("pdf")}
          </button>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={nominative}
            onChange={(e) => setNominative(e.target.checked)}
          />
          {t("nominative")}
        </label>
      </section>
    </>
  );
}
