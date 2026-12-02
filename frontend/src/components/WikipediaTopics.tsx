import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Papa from "papaparse";
import type { ArticleTopics, Session } from "../types";
import type { FollowupResult } from "../analysis/followup";
import {
  articleEdits,
  articleKey,
  creationType,
  summarizeArticles,
  type ArticleKind,
} from "../analysis/articleTopics";
import { api, retry } from "../api";
import { download } from "../exports";

export function WikipediaTopics({
  session,
  result,
  save,
}: {
  session: Session;
  result: FollowupResult;
  save: (cache: Record<string, ArticleTopics>, kind: ArticleKind) => void;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<ArticleKind>(
    session.article_topics_kind === "modification"
      ? "modification"
      : "creation",
  );
  const metric = "articles";
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const detailed = false;
  const [cache, setCache] = useState(session.article_topics ?? {});
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [running, setRunning] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const values = useRef(cache);
  const saveRef = useRef(save);
  saveRef.current = save;
  const edits = useMemo(
    () =>
      articleEdits(result, session).filter(
        (edit) =>
          !edit.deleted_page &&
          session.article_status?.[`${edit.project}:${edit.revision}`]
            ?.status !== "deleted",
      ),
    [result, session],
  );
  const candidates = edits.filter(
    (edit) =>
      !edit.deleted_page &&
      (kind === "both" ||
        creationType(edit, cache[articleKey(edit)]) !== (kind !== "creation")),
  );
  const queryKey = edits.map((e) => e.project + ":" + e.revision).join("|");
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);
  useEffect(() => {
    controller.current?.abort();
    setRunning(false);
    setProgress(null);
    setOpen(false);
  }, [queryKey, kind]);
  const summary = useMemo(
    () => summarizeArticles(edits, cache, kind, metric, detailed),
    [edits, cache, kind, metric, detailed],
  );
  const subtopics = useMemo(
    () => summarizeArticles(edits, cache, kind, metric, true),
    [edits, cache, kind],
  );
  const subtopicLabel = (topic: string) =>
    t(
      "topics.labels." +
        topic.split(".").at(-1)!.replaceAll("*", "").toLowerCase(),
      { defaultValue: topic.split(".").at(-1)!.replaceAll("_", " ") },
    );
  const number = (n: number) =>
    n.toLocaleString(i18n.resolvedLanguage, { maximumFractionDigits: 1 });
  const share = (n: number, total: number) =>
    total ? number((n / total) * 100) + " %" : "0 %";
  const topicLabel = (topic: string) =>
    detailed
      ? t(
          "topics.labels." +
            topic.split(".").at(-1)!.replaceAll("*", "").toLowerCase(),
          { defaultValue: topic.split(".").at(-1)!.replaceAll("_", " ") },
        )
      : t("topics.groups." + topic);
  async function run(reset = false) {
    setOpen(true);
    if (controller.current && !controller.current.signal.aborted) return;
    const abort = new AbortController();
    controller.current = abort;
    setRunning(true);
    const byArticle = new Map<string, (typeof candidates)[number]>();
    for (const edit of candidates) {
      const key = articleKey(edit);
      const previous = byArticle.get(key);
      if (!previous || edit.revision < previous.revision)
        byArticle.set(key, edit);
    }
    const articles = [...byArticle.entries()];
    if (reset) {
      const keys = new Set(articles.map(([key]) => key));
      values.current = Object.fromEntries(
        Object.entries(values.current).filter(([key]) => !keys.has(key)),
      );
      setCache(values.current);
    }
    let done = articles.filter(
      ([key]) =>
        values.current[key] &&
        values.current[key].status !== "unavailable" &&
        !(kind !== "creation" && values.current[key].model_skipped),
    ).length;
    setProgress({ done, total: articles.length });
    try {
      for (const [key, edit] of articles) {
        if (abort.signal.aborted) break;
        if (
          values.current[key] &&
          values.current[key].status !== "unavailable" &&
          !(kind !== "creation" && values.current[key].model_skipped)
        )
          continue;
        let metadata: ArticleTopics;
        try {
          metadata = await retry(
            () =>
              api<ArticleTopics>(
                "article-topics",
                {
                  project: edit.project,
                  title: edit.title,
                  page_id: edit.page_id,
                  ...(kind === "creation" && typeof edit.new_page !== "boolean"
                    ? { creation_revision: edit.revision }
                    : {}),
                },
                abort.signal,
              ),
            () => {},
            abort.signal,
          );
          if (
            !["classified", "unclassified", "excluded"].includes(
              metadata.status,
            ) ||
            metadata.model !== "outlink-topic-model" ||
            metadata.threshold !== 0.5 ||
            !Array.isArray(metadata.topics)
          )
            throw new Error("Invalid model response");
        } catch {
          if (abort.signal.aborted) break;
          metadata = {
            project: edit.project,
            title: edit.title,
            page_id: edit.page_id ?? null,
            first_revision: null,
            model: "outlink-topic-model",
            threshold: 0.5,
            fetched_at: new Date().toISOString(),
            status: "unavailable",
            topics: [],
          };
        }
        if (abort.signal.aborted) break;
        values.current = { ...values.current, [key]: metadata };
        setCache(values.current);
        setProgress({ done: ++done, total: articles.length });
      }
    } finally {
      if (alive.current && controller.current === abort) {
        controller.current = null;
        setRunning(false);
        saveRef.current(values.current, kindRef.current);
      }
    }
  }
  return (
    <section className="wikipedia-topics" aria-labelledby="topics-title">
      <details className="topics-disclosure">
        <summary>
          <h3 id="topics-title">{t("topics.title")}</h3>
        </summary>
        <p>{t("topics.intro")}</p>
        <p className="hint">{t("topics.independent")}</p>
        <details className="topic-method">
          <summary>{t("topics.methodTitle")}</summary>
          <p>{t("topics.method")}</p>
          <p>{t("topics.methodLimits")}</p>
          <p>{t("topics.enterprise")}</p>
          <p>
            <a
              href="https://meta.wikimedia.org/wiki/Wikimedia_Enterprise/Access"
              target="_blank"
              rel="noreferrer"
            >
              {t("topics.enterpriseLink")}
            </a>
          </p>
          <a
            href="https://meta.wikimedia.org/wiki/Machine_learning_models/Production/Language_agnostic_link-based_article_topic"
            target="_blank"
            rel="noreferrer"
          >
            {t("topics.modelLink")}
          </a>
        </details>
        <div className="settings-grid">
          <label>
            <span id="topics-kind-label">{t("topics.kind")}</span>
            <select
              aria-labelledby="topics-kind-label"
              value={kind}
              onChange={(e) => {
                const next = e.target.value as ArticleKind;
                setKind(next);
                saveRef.current(values.current, next);
              }}
            >
              {(["creation", "modification"] as const).map((v) => (
                <option key={v} value={v}>
                  {t("topics.kinds." + v)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="actions">
          <button
            className="primary"
            aria-expanded={open}
            aria-controls={open ? "topic-analysis-content" : undefined}
            disabled={running || !edits.length}
            onClick={() => void run(!(open && summary.pending > 0))}
          >
            {t("topics.launch")}
          </button>
          {running && (
            <button onClick={() => controller.current?.abort()}>
              {t("pause")}
            </button>
          )}
          {open && summary.unavailable > 0 && (
            <button disabled={running} onClick={() => void run()}>
              {t("topics.resume")}
            </button>
          )}
        </div>
        {!edits.length && <p className="hint">{t("topics.empty")}</p>}
        <p className="hint">{t("topics.actionsHelp")}</p>
        {open && (
          <div id="topic-analysis-content">
            {!result.complete && (
              <p className="notice">{t("topics.partial")}</p>
            )}
            {running && progress && (
              <p role="status">{t("topics.progress", progress)}</p>
            )}
            {running && (
              <progress
                aria-label={t("topics.progressLabel")}
                max={progress?.total || 1}
                value={progress?.done ?? 0}
              />
            )}
            <p className="hint">{t("topics.period")}</p>
            <p className="hint">{t("topics.examinedHelp")}</p>
            <p className="notice">
              {t("topics.answer", {
                contributors: number(summary.contributors),
                total: number(result.n),
                rate: share(summary.contributors, result.n),
                articles: number(summary.articles),
                edits: number(summary.selected.length),
              })}
            </p>
            <h3>{t("topics.ranking")}</h3>
            <p className="hint">
              {t("topics.base." + metric, { count: number(summary.base) })}{" "}
              {t("topics.overlap")}
            </p>
            <p role="status">
              {(
                [
                  ["classifiedCount", summary.classified],
                  ["unclassifiedCount", summary.unclassified],
                  ["unavailableCount", summary.unavailable],
                  ["pendingCount", summary.pending],
                ] as const
              )
                .filter(([, count]) => count > 0)
                .map(([label, count]) => t("topics." + label, { count }))
                .join(" ; ")}
            </p>
            {summary.unavailable > 0 && (
              <p className="notice">{t("topics.unavailable")}</p>
            )}
            {summary.excluded > 0 && (
              <p className="hint">
                {t("topics.excluded", { count: summary.excluded })}
              </p>
            )}
            {summary.rows.length ? (
              <>
                <ol className="topic-bars" aria-label={t("topics.ranking")}>
                  {summary.rows.slice(0, 10).map((row) => (
                    <li key={row.topic}>
                      <span className="topic-name">
                        {topicLabel(row.topic)}
                      </span>
                      <span className="topic-bar-track" aria-hidden="true">
                        <span style={{ width: row.percent + "%" }} />
                      </span>
                      <strong>
                        {number(row.count)} ({number(row.percent)} %)
                      </strong>
                    </li>
                  ))}
                </ol>
                {subtopics.rows.length > 0 && (
                  <>
                    <h4>{t("topics.subtopicsTitle")}</h4>
                    <ol
                      className="topic-bars topic-subtopics"
                      aria-label={t("topics.subtopicsTitle")}
                    >
                      {subtopics.rows.slice(0, 10).map((row) => (
                        <li key={row.topic}>
                          <span className="topic-name">
                            {subtopicLabel(row.topic)}
                          </span>
                          <span className="topic-bar-track" aria-hidden="true">
                            <span style={{ width: row.percent + "%" }} />
                          </span>
                          <strong>
                            {number(row.count)} ({number(row.percent)} %)
                          </strong>
                        </li>
                      ))}
                    </ol>
                  </>
                )}
                <details>
                  <summary>{t("topics.allThemes")}</summary>
                  <div
                    className="table-scroll"
                    tabIndex={0}
                    role="region"
                    aria-label={t("topics.ranking")}
                  >
                    <table>
                      <caption>{t("topics.ranking")}</caption>
                      <thead>
                        <tr>
                          <th>{t("topics.theme")}</th>
                          <th>{t("count")}</th>
                          <th>{t("topics.share")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summary.rows.map((row) => (
                          <tr key={row.topic}>
                            <th scope="row">{topicLabel(row.topic)}</th>
                            <td>{number(row.count)}</td>
                            <td>{number(row.percent)} %</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
                <button
                  onClick={() =>
                    download(
                      new Blob(
                        [
                          "\ufeff" +
                            Papa.unparse(
                              [
                                ...summary.rows.map((row) => ({
                                  ...row,
                                  level: "theme",
                                })),
                                ...subtopics.rows.map((row) => ({
                                  ...row,
                                  level: "subtopic",
                                })),
                              ].map((row) => ({
                                theme:
                                  row.level === "theme"
                                    ? topicLabel(row.topic)
                                    : subtopicLabel(row.topic),
                                level: row.level,
                                deleted_articles_excluded: true,
                                metric,
                                kind,
                                count: row.count,
                                percent: row.percent,
                                base: summary.base,
                                model: "outlink-topic-model",
                                threshold: 0.5,
                                period_start: result.start,
                                period_end: result.observedEnd,
                                analysis_time_zone: result.timeZone,
                                observation_mode:
                                  session.params.observation?.mode ??
                                  "after_event",
                                wikipedia_languages:
                                  result.question.wikipedia_languages.join("|"),
                                projects:
                                  result.question.projects?.join("|") ??
                                  "selected_families",
                                classified_articles: summary.classified,
                                unclassified_articles: summary.unclassified,
                                unavailable_articles: summary.unavailable,
                                pending_articles: summary.pending,
                                deleted_articles_without_topic: summary.deleted,
                                include_deleted_creations:
                                  result.question.include_deleted_creations !==
                                  false,
                                include_deleted_modifications:
                                  result.question
                                    .include_deleted_modifications !== false,
                              })),
                              { escapeFormulae: true },
                            ),
                        ],
                        { type: "text/csv;charset=utf-8" },
                      ),
                      "thematiques-wikipedia.csv",
                    )
                  }
                >
                  {t("topics.export")}
                </button>
              </>
            ) : (
              <p className="hint">{t("topics.noThemes")}</p>
            )}
          </div>
        )}
      </details>
    </section>
  );
}
