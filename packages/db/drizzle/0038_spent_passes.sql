-- How many forms an unfinished pass had opened was not kept before 0037, and one that broke off left
-- no trace. So all 25 count as opened. The pass can still be finished, and the next one has its own.
UPDATE application_runs SET forms_opened = greatest(forms_opened, 25) WHERE finished_at IS NULL;
