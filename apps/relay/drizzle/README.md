# Relay migrations

Use **expand/contract** across releases. Railway runs forward-only migrations before
switching traffic, so the previous relay can still be serving requests against the
new schema. A rollback also runs older code against that schema.

1. Expand with additive changes. Keep old columns readable and accept old writes.
2. Deploy compatible readers and writers, backfill existing rows and verify the data.
3. Contract in a later migration only after the old code is drained and every
   supported rollback version works without the old schema.

For a contract migration, put a comment on the first nonblank line of the new SQL
file explaining why the change is safe, for example:

    -- contract: All supported relay versions write the new field and the backfill is complete.

Run `pnpm check:migrations` before committing. It flags `DROP COLUMN`, `RENAME` and
`SET NOT NULL` without that comment. This is a review aid for generated SQL. Check
other incompatible changes manually, including type changes and new constraints.
Never edit an applied migration to add the comment.
