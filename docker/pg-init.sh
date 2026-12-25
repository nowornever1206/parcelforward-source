#!/bin/sh
# Same roles as deploy/install.sh: pf_owner owns the tables (migrations), pf_app is what the app logs in as
# (no DDL, row-level security applies). Passwords are throw-away test values from compose.yml.
set -eu
psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres <<SQL
create role pf_owner login nosuperuser nocreaterole nocreatedb password '$PF_OWNER_PW';
create role pf_app login nosuperuser nocreaterole nocreatedb noinherit password '$PF_APP_PW';
create database consolidation owner pf_owner;
SQL
psql -X -q -v ON_ERROR_STOP=1 -U postgres -d consolidation <<SQL
revoke all on database consolidation from public;
grant connect on database consolidation to pf_owner, pf_app;
create extension if not exists pg_stat_statements;
SQL
