import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, retry } from "../api";
import type { Edit } from "../types";

interface Recording {
  revision: number;
  page_id: number;
  title: string;
}

interface Lookup {
  recordings: Recording[];
  unverified: number;
}

export function LinguaLibre({
  edits,
  timeZone,
}: {
  edits: Edit[];
  timeZone: string;
}) {
  const { t, i18n } = useTranslation();
  const [enabled, setEnabled] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState(0);
  const candidates = useMemo(
    () =>
      new Map(
        edits
          .filter(
            (e) =>
              e.project === "commonswiki" &&
              e.namespace === 6 &&
              e.revision > 0 &&
              e.new_page !== false &&
              !e.deleted_page,
          )
          .map((e) => [e.revision, e]),
      ),
    [edits],
  );
  const [result, setResult] = useState<
    | (Lookup & {
        source: typeof candidates;
        attempt: number;
        done: boolean;
        checked: number;
      })
    | null
  >(null);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function check() {
      const revisions = [...candidates.keys()];
      const data: Lookup = { recordings: [], unverified: 0 };
      let checked = 0;
      for (let offset = 0; offset < revisions.length; offset += 50) {
        const batch = revisions.slice(offset, offset + 50);
        try {
          const response = await retry(
            () => api<Lookup>("lingua-libre", { revisions: batch }, signal),
            () => {},
            signal,
          );
          data.recordings.push(...response.recordings);
          data.unverified += response.unverified;
        } catch {
          if (signal.aborted) return;
          data.unverified += batch.length;
        }
        if (signal.aborted) return;
        checked += batch.length;
        setResult({
          ...data,
          recordings: [...data.recordings],
          source: candidates,
          attempt,
          checked,
          done: checked === revisions.length,
        });
      }
    }
    void check();
    return () => controller.abort();
  }, [enabled, candidates, attempt]);

  const current =
    result?.source === candidates && result.attempt === attempt ? result : null;
  const rows = (current?.recordings ?? [])
    .map((recording) => ({
      ...recording,
      edit: candidates.get(recording.revision)!,
    }))
    .sort((a, b) => b.edit.timestamp.localeCompare(a.edit.timestamp));
  const pages = Math.max(1, Math.ceil(rows.length / 25));
  const currentPage = Math.min(page, pages - 1);
  const date = new Intl.DateTimeFormat(i18n.resolvedLanguage, {
    dateStyle: "medium",
    timeZone,
  });

  return (
    <section className="panel" aria-label={t("linguaLibre.title")}>
      <h2>{t("linguaLibre.title")}</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => {
            setEnabled(event.currentTarget.checked);
            setPage(0);
            setAttempt((value) => value + 1);
          }}
        />
        {t("linguaLibre.filter")}
      </label>
      {enabled && (
        <>
          <p className="hint">{t("linguaLibre.help")}</p>
          {candidates.size > 0 && !current?.done ? (
            <p role="status">
              {t("linguaLibre.progress", {
                done: current?.checked ?? 0,
                total: candidates.size,
              })}
            </p>
          ) : (
            <p role="status">
              {rows.length > 0 || current?.unverified
                ? t("linguaLibre.summary", {
                    count: rows.length,
                    accounts: new Set(rows.map(({ edit }) => edit.username))
                      .size,
                  })
                : t("linguaLibre.empty")}
            </p>
          )}
          {current?.done && current.unverified > 0 && (
            <div className="actions">
              <p>
                {t("linguaLibre.unverified", { count: current.unverified })}
              </p>
              <button
                onClick={() => {
                  setPage(0);
                  setAttempt((value) => value + 1);
                }}
              >
                {t("linguaLibre.retry")}
              </button>
            </div>
          )}
          {rows.length > 0 && (
            <div className="table-scroll">
              <table aria-label={t("linguaLibre.title")}>
                <thead>
                  <tr>
                    <th scope="col">{t("linguaLibre.account")}</th>
                    <th scope="col">{t("linguaLibre.date")}</th>
                    <th scope="col">{t("linguaLibre.file")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows
                    .slice(currentPage * 25, (currentPage + 1) * 25)
                    .map(({ revision, page_id, title, edit }) => (
                      <tr key={revision}>
                        <td>{edit.username}</td>
                        <td>
                          <time dateTime={edit.timestamp}>
                            {date.format(new Date(edit.timestamp))}
                          </time>
                        </td>
                        <td>
                          <a
                            href={`https://commons.wikimedia.org/?curid=${page_id}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {title.replace(/^File:/, "")}
                          </a>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 && (
            <div className="actions">
              <button
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                {t("previous")}
              </button>
              <span>{t("page", { page: currentPage + 1, total: pages })}</span>
              <button
                disabled={currentPage + 1 >= pages}
                onClick={() => setPage(currentPage + 1)}
              >
                {t("next")}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
