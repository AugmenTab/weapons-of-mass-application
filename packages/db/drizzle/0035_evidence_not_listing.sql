-- Code from before 0028 does not know that a source can be a supporting page and would show it, and
-- judge it, as a listing. The database therefore hands such a source only to a connection that says
-- it knows the difference (packages/db/src/client.ts). Going back to earlier code then hides them.
ALTER POLICY tenant_select ON lead_sources USING (
  tenant_id = current_setting('app.tenant_id')::uuid
  AND (purpose = 'listing' OR current_setting('app.knows_purpose', true) = 'on')
);
