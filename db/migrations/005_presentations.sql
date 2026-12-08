CREATE TABLE research_threads (
 id TEXT PRIMARY KEY, author_id TEXT NOT NULL REFERENCES users(id),
 title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','completed')),
 progress TEXT NOT NULL DEFAULT '', open_questions TEXT NOT NULL DEFAULT '',
 revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE presentations (
 id TEXT PRIMARY KEY, author_id TEXT NOT NULL REFERENCES users(id),
 title TEXT NOT NULL, date TEXT NOT NULL, presenter TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('paper','technical')),
 status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','presented')),
 summary TEXT NOT NULL DEFAULT '', reference_url TEXT NOT NULL DEFAULT '',
 thread_id TEXT REFERENCES research_threads(id),
 revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX presentations_date ON presentations(date DESC,id);
CREATE INDEX presentations_thread ON presentations(thread_id,date,id);
CREATE TABLE presentation_tags (
 presentation_id TEXT NOT NULL REFERENCES presentations(id) ON DELETE CASCADE,
 tag TEXT NOT NULL COLLATE NOCASE, PRIMARY KEY(presentation_id,tag)
);
CREATE INDEX presentation_tags_tag ON presentation_tags(tag);
CREATE TABLE presentation_papers (
 presentation_id TEXT NOT NULL REFERENCES presentations(id) ON DELETE CASCADE,
 paper_id TEXT NOT NULL REFERENCES papers(id), PRIMARY KEY(presentation_id,paper_id)
);
CREATE INDEX presentation_papers_paper ON presentation_papers(paper_id);
CREATE TABLE presentation_slides (
 id TEXT PRIMARY KEY, presentation_id TEXT NOT NULL REFERENCES presentations(id) ON DELETE CASCADE,
 name TEXT NOT NULL, storage_path TEXT NOT NULL UNIQUE, media_type TEXT NOT NULL,
 size INTEGER NOT NULL CHECK(size > 0), created_at INTEGER NOT NULL
);
CREATE INDEX presentation_slides_presentation ON presentation_slides(presentation_id,created_at,id);
CREATE TABLE research_updates (
 id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES research_threads(id) ON DELETE CASCADE,
 author_id TEXT NOT NULL REFERENCES users(id), body TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX research_updates_thread ON research_updates(thread_id,created_at,id);
