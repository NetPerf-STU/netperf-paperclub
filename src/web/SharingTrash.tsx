import { useEffect, useState } from "react";
import type {
  Presentation,
  PresentationList,
  ResearchThread,
} from "../shared/types.ts";
import { api, useAction, useDebouncedValue, useResource } from "./api.ts";
import { dateLabel, SharingNav } from "./sharing.tsx";
import { Empty, Loading, Notice } from "./ui.tsx";
import { routeParams } from "./navigation.ts";

export function SharingTrashPage() {
  const [section, setSection] = useState<"presentations" | "topics">(() =>
      routeParams().get("kind") === "topics" ? "topics" : "presentations",
    ),
    [query, setQuery] = useState(""),
    [offset, setOffset] = useState(0),
    [version, setVersion] = useState(0),
    [restored, setRestored] = useState<{ title: string; route: string } | null>(
      null,
    );
  const settled = useDebouncedValue(query.trim());
  const presentations = useResource<PresentationList>(
    section === "presentations"
      ? `/presentations?${new URLSearchParams({ trash: "1", q: settled, offset: String(offset) })}`
      : null,
    version,
  );
  const topics = useResource<{ threads: ResearchThread[] }>(
    section === "topics" ? "/research-threads?trash=1" : null,
    version,
  );
  const action = useAction();
  useEffect(() => {
    history.replaceState(
      null,
      "",
      section === "topics" ? "#sharing-trash?kind=topics" : "#sharing-trash",
    );
  }, [section]);
  useEffect(() => {
    const restore = () => {
      if (location.hash.slice(1).split("?")[0] === "sharing-trash") {
        setSection(
          routeParams().get("kind") === "topics" ? "topics" : "presentations",
        );
        setOffset(0);
        setQuery("");
      }
    };
    window.addEventListener("hashchange", restore);
    return () => window.removeEventListener("hashchange", restore);
  }, []);
  const refresh = () => setVersion((value) => value + 1);
  const pending =
    action.busy ||
    presentations.pending ||
    topics.pending ||
    settled !== query.trim();
  const filteredTopics = topics.data?.threads.filter((item) =>
    `${item.title} ${item.description}`
      .toLocaleLowerCase()
      .includes(settled.toLocaleLowerCase()),
  );
  const items: (Presentation | ResearchThread)[] =
    section === "presentations"
      ? presentations.data?.presentations || []
      : filteredTopics || [];
  const error = presentations.error || topics.error;
  return (
    <div className="sharing-page">
      <div className="page-heading">
        <div>
          <h1>Trash</h1>
          <p>Restore deleted presentations and topics you can manage.</p>
        </div>
      </div>
      <SharingNav trash />
      <div
        className="sharing-inline-actions sharing-trash-switch"
        role="group"
        aria-label="Trash category"
      >
        {(
          [
            ["presentations", "Presentations"],
            ["topics", "Topics"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            className={section === value ? "selected" : ""}
            aria-pressed={section === value}
            disabled={action.busy}
            onClick={() => {
              setSection(value);
              setOffset(0);
              setQuery("");
              action.clear();
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <label className="field">
        <span>Search Trash</span>
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOffset(0);
          }}
          placeholder="Search deleted titles…"
        />
      </label>
      <div className="sharing-results-bar">
        <span role="status">
          {pending
            ? "Updating…"
            : `${section === "presentations" ? presentations.data?.total || 0 : items.length} deleted ${section}`}
        </span>
        <button className="text-button" disabled={pending} onClick={refresh}>
          Refresh
        </button>
      </div>
      <Notice>{error || action.error}</Notice>
      {action.errorStatus === 409 && (
        <button
          className="text-button"
          onClick={() => {
            action.clear();
            refresh();
          }}
        >
          Refresh Trash
        </button>
      )}
      {restored && (
        <p className="success" role="status">
          {restored.title} was restored.{" "}
          <a href={`#${restored.route}`}>
            Open restored{" "}
            {restored.route.startsWith("presentation/")
              ? "presentation"
              : "topic"}{" "}
            →
          </a>
        </p>
      )}
      <div aria-busy={pending}>
        {presentations.loading || topics.loading ? (
          <Loading />
        ) : items.length ? (
          <div className="sharing-trash-list">
            {items.map((item) => (
              <article
                key={item.id}
                className="sharing-trash-record"
                aria-label={item.title}
              >
                <div>
                  <h2>{item.title}</h2>
                  <p className="muted">
                    {"date" in item
                      ? `${dateLabel(item.date)} · ${item.presenter}`
                      : `${item.presentationCount} linked presentations`}
                  </p>
                  <small>
                    Deleted{" "}
                    {item.deletedAt
                      ? new Date(item.deletedAt).toLocaleString("en")
                      : ""}
                  </small>
                </div>
                <button
                  disabled={pending}
                  onClick={() =>
                    void action.run(async () => {
                      await api(
                        `/${section === "presentations" ? "presentations" : "research-threads"}/${item.id}/restore`,
                        "POST",
                        { revision: item.revision },
                      );
                      setRestored({
                        title: item.title,
                        route: `${section === "presentations" ? "presentation" : "research-thread"}/${item.id}`,
                      });
                      refresh();
                    })
                  }
                >
                  Restore{" "}
                  {section === "presentations" ? "presentation" : "topic"}
                </button>
              </article>
            ))}
          </div>
        ) : !error ? (
          <Empty
            title={
              query ? "No matching deleted items" : `No deleted ${section}`
            }
          >
            {query
              ? "Try another search."
              : "Items you delete will appear here and can be restored."}
          </Empty>
        ) : null}
      </div>
      {section === "presentations" &&
        !!presentations.data &&
        presentations.data.total > 50 && (
          <div className="pagination">
            <button
              disabled={pending || offset === 0}
              onClick={() => setOffset((value) => Math.max(0, value - 50))}
            >
              Previous
            </button>
            <span>Page {Math.floor(offset / 50) + 1}</span>
            <button
              disabled={pending || offset + 50 >= presentations.data.total}
              onClick={() => setOffset((value) => value + 50)}
            >
              Next
            </button>
          </div>
        )}
    </div>
  );
}
