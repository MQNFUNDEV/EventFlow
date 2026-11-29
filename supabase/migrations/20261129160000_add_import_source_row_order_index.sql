-- Supports the import-history keyset scan ordered by source_row_number, id.
-- The existing (batch_id, source_row_number) index cannot satisfy the
-- unfiltered global ordering used by the import-history screen.
CREATE INDEX IF NOT EXISTS participant_import_rows_source_row_number_id_idx
  ON public.participant_import_rows (source_row_number ASC, id ASC);
