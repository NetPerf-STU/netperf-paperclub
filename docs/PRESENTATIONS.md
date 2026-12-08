# Weekly presentations and topic follow-up

Any signed-in member can use **Presentations → Archive → Upload files** to share materials. Select one or more files; each successful upload appears as its own file entry. You do not need to enter a title, presenter, or topic. The archive uses the filename (without the extension) as its title, records the uploader and date, and does not mark the file as a planned or completed talk. Edit the entry later to classify it as a paper reading or technical talk.

Supported formats: PDF, PowerPoint (.ppt and .pptx), Word (.docx), Markdown (.md) and plain text (.txt), up to 50 MiB per file. Markdown and text must be UTF-8 without NUL characters. Signed-in members can download the original; the uploader or an administrator can edit, move, replace, delete or restore it subject to the same destination permissions as other attachments.

The preview opens in Paperclub. PDFs use the browser's PDF viewer. Text previews show up to 256 KiB. Markdown displays basic headings, lists, and fenced code without executing HTML or loading remote images. DOCX and PPTX provide text previews rather than page or slide layouts. Image-only or very large documents may have no text preview. Legacy PPT is download-only. Use **Download original** when you need the full layout or editable source.

## Recording a weekly presentation

1. Select **New presentation**. Choose the talk date and attach slides or notes in this form. Files selected together belong to the same talk.
2. Check **Topic** (the talk title) and **Presenter** (the person speaking), choose Paper or Technical, and optionally add tags or link papers. Submit once to create the entry and upload its attachments.
3. The archive uses the meeting date in the Asia/Shanghai time zone: today and earlier dates count as Presented; future dates count as Planned. Changing the date changes the result. Standalone file uploads are not talks.
4. To continue a research topic, open its timeline and choose **Add presentation**. The topic is linked automatically. Existing summaries, references and topic links are retained when a presentation is edited.

## Topic follow-up

**Presentations → Topic follow-up** groups related presentations into a continuing research thread. A topic has a description, an Active/Paused/Completed state, a current progress summary and open questions. Its detail page lists linked presentations in date order and a progress log with authors and timestamps.

Any signed-in member can record a progress update. The topic's creator or an administrator can revise its summary, open questions and state. A presentation's creator or an administrator can edit its metadata and upload files; the speaker field records who presented and does not grant permissions. All signed-in members can read these shared records and download slides.

An update's author or an administrator can edit, delete or restore that update. Creating the topic does not grant permission to rewrite another member's progress update.

These research threads and presentation tags are separate from the library's existing majority-vote paper Topics. They do not change the classification of a paper or bypass its proposal workflow. Follow-up means continuing the topic; this release does not send subscriptions or notifications.

## Correcting an entry or its slides

| Situation                               | What to do                                                                                                                                                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wrong paper, tag, speaker, date or type | Edit the presentation and correct the metadata. Remove an incorrect paper association; the uploaded files stay attached.                                                                                           |
| Right file, wrong name                  | Choose Rename for the slide attachment and keep its file extension. This changes its display/download name without uploading it again.                                                                             |
| File uploaded to the wrong presentation | Move the attachment to the intended presentation. You need edit permission on both presentations; its version history moves with it. If either entry changed while you were working, refresh both before retrying. |
| Revised slides for the same talk        | Replace the existing attachment with the revised file. Earlier versions remain available in the attachment's version history.                                                                                      |
| Need an earlier revision                | Download that historical version, or restore it as the current version. Restoring does not erase the versions created after it.                                                                                    |
| Accidental duplicate upload             | Use the existing attachment or replace it. An active same-name attachment is rejected instead of silently overwritten; choose a distinct name only when the files should be separate attachments.                  |

Renaming and moving preserve the stored file contents. Replacement uploads use the same format and size checks as new uploads. A presentation can have at most 20 active attachments; a deleted attachment must also fit the name and capacity rules before it can be restored.

Each change checks the record's revision. A conflict means someone changed it since the page was loaded; refresh, review the latest state and retry. Do not work around a conflict by repeatedly uploading the file.

## Recovering accidental deletions

Deleting an attachment, presentation, topic or progress update moves it to a recoverable state. Open **Presentations → Trash** for deleted presentations and topics, **Deleted slides** inside a presentation for its attachments, or **Deleted updates** inside a topic for its progress entries. Restoration follows the same author-or-administrator permissions as editing; moving an attachment also requires permission on its destination.

- Restore a deleted presentation before restoring or managing its attachments. Restoring the presentation keeps any attachments that had already been deleted individually in the trash.
- Deleting a topic does not delete its presentations or clear their topic associations. Restoring the topic reconnects the existing history. A progress update deleted separately remains deleted when the topic is restored.
- A deleted attachment retains its file versions. If its old name is now used by another active attachment, resolve the name conflict before restoring it.
- For an incorrect progress entry, its author or an administrator can edit it or restore it after deletion. Other members can add their own follow-up rather than editing that author's entry.

There is no automatic permanent cleanup. Deleted records and historical slide files continue to consume storage; the trash is a recovery tool, not a way to free disk space. Do not remove files manually from the upload directory to imitate permanent deletion.

## Storage and operations

Metadata and relationships live in SQLite. Files live under:

```text
<UPLOADS_PATH>/presentations/<year>/<presentation-id>/<file-id>.<extension>
```

`UPLOADS_PATH` defaults to `uploads` beside the configured database. Original filenames are stored as metadata; generated IDs determine disk paths. The year and presentation directory describe where a version was first stored. Renaming an attachment, moving it to another presentation or changing a presentation date does not rewrite existing storage paths; SQLite records its current association. Do not infer a file's current owner or presentation solely from its directory name.

Files and historical versions are downloaded through the authenticated API, not through a public static directory. File names and content signatures are checked; this is not malware scanning, and members should only upload trusted slide files.

Keep the database and uploads in persistent storage outside the application checkout. Back up both together, including historical versions and deleted items; the existing SQLite backup command alone does not include slides. Stop writes while taking a matched database/files snapshot. A backup of only visible/current files cannot restore the version history or trash. See [Deployment and administration](DEPLOYMENT.md#backups-and-upgrades) for backup and restore instructions.

Migration `005_presentations.sql` adds the presentation and follow-up tables without changing the corpus or existing user/folder/topic data. Migration `006_archive_lifecycle.sql` adds recovery and version metadata, preserving existing attachments as their initial versions. Migration `007_file_archive.sql` distinguishes quick uploads from classified presentations; existing talks keep their type and status. Back up the running installation before applying migrations; a rollback must use the matching application image, database and complete upload snapshot.
