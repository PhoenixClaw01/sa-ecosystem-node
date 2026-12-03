-- Optional per-listing receipt table for an operator who posts receipts over HTTP.
-- The node does not create this table. Stdout JSON lines are on by default and do not use it.
-- HTTP POST of receipts stays off until MCP_TELEMETRY_RECEIPTS_URL is set. Point it here, not at
-- the mcp_tool_calls table, which has no receipt columns.
-- Do not add columns for wallet addresses, player ids, IP addresses, User-Agent strings, referrers,
-- or query text. Those values are not in the event.

create table if not exists listing_receipts (
  id bigint generated always as identity primary key,
  event text not null check (event = 'listing_receipt'),
  receipt text not null check (receipt in ('lookup', 'click')),
  listing_key text not null check (listing_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$'),
  surface text not null check (surface in ('list_listings', 'search_hub', 'ecosystem_pulse', 'pulse_md', 'go')),
  called_at timestamptz not null,
  env text not null check (env ~ '^[a-z0-9_-]{1,24}$'),
  client_family text not null check (client_family in ('cursor', 'claude', 'vscode', 'chatgpt', 'browser', 'node', 'unknown')),
  self_traffic boolean not null default false
);

create index if not exists listing_receipts_key_idx on listing_receipts (listing_key, receipt, called_at desc);

alter table listing_receipts enable row level security;
alter table listing_receipts force row level security;

-- FORCE ROW LEVEL SECURITY applies the policies to the table owner as well.
-- Add an insert policy only for the role whose key you set as MCP_TELEMETRY_KEY.
-- Do not add a policy that lets the public read this table.
-- Example, after that role exists:
-- create policy listing_receipts_insert on listing_receipts
--   for insert to mcp_telemetry with check (true);
