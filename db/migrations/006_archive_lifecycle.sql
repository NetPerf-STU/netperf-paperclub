ALTER TABLE presentations ADD COLUMN deleted_at INTEGER;
ALTER TABLE research_threads ADD COLUMN deleted_at INTEGER;
ALTER TABLE presentation_slides ADD COLUMN deleted_at INTEGER;
ALTER TABLE presentation_slides ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE research_updates ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE research_updates ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE research_updates ADD COLUMN deleted_at INTEGER;
UPDATE research_updates SET updated_at=created_at;
CREATE TABLE slide_versions (
 id TEXT PRIMARY KEY, slide_id TEXT NOT NULL REFERENCES presentation_slides(id) ON DELETE CASCADE,
 version INTEGER NOT NULL, name TEXT NOT NULL, storage_path TEXT NOT NULL,
 media_type TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>0), created_at INTEGER NOT NULL,
 UNIQUE(slide_id,version)
);
INSERT INTO slide_versions(id,slide_id,version,name,storage_path,media_type,size,created_at)
 SELECT id,id,1,name,storage_path,media_type,size,created_at FROM presentation_slides;
CREATE INDEX slide_versions_slide ON slide_versions(slide_id,version);
