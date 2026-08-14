-- The engine is the system of record for tasks: they are `task` entities read
-- through list-tool / entity-tool and written through create-task-tool and
-- complete-task-tool. The local board tables were a placeholder from before the
-- engine's shape was known and no longer hold anything.
--
-- What stays in D1 is only what the engine cannot hold for us: this app's own
-- login sessions, the local user records keyed on the OIDC `sub`, the in-flight
-- PKCE/state material, and the read cache.
DROP TABLE IF EXISTS cards;
DROP TABLE IF EXISTS lists;
DROP TABLE IF EXISTS boards;
