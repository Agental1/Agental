-- Round 13, group 1: what a role search returns, stored where the performer's
-- card can read it. Additive only: nullable columns or columns with a default,
-- and one trigger function replaced (no table, column or row removed).

-- The application deadline of a role (shared listing).
ALTER TABLE "Brief" ADD COLUMN IF NOT EXISTS "deadline" TIMESTAMP(3);
ALTER TABLE "Brief" ADD COLUMN IF NOT EXISTS "deadlineText" TEXT;

-- About this performer: match score (0 to 100), why it fits (JSON string[]),
-- and a short briefing.
ALTER TABLE "ApplicationDraft" ADD COLUMN IF NOT EXISTS "matchScore" INTEGER;
ALTER TABLE "ApplicationDraft" ADD COLUMN IF NOT EXISTS "matchReasons" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "ApplicationDraft" ADD COLUMN IF NOT EXISTS "briefing" TEXT;

-- "Roles found": the search completion now writes one notification per search
-- (src/lib/n8n/casting.ts), so a draft written by a search (idempotency key
-- "n8n:...") no longer adds one per role. Drafts from anywhere else notify as
-- before.
CREATE OR REPLACE FUNCTION agental_notify_draft_insert() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_user TEXT; v_role TEXT;
BEGIN
  IF NEW."idempotencyKey" LIKE 'n8n:%' THEN RETURN NEW; END IF;
  SELECT p."userId" INTO v_user FROM "ArtistProfile" p WHERE p.id = NEW."profileId";
  SELECT coalesce(b."roleName", b.title) INTO v_role FROM "Brief" b WHERE b.id = NEW."briefId";
  PERFORM agental_notify(v_user, 'ROLE_FOUND', 'New role found', v_role,
    '/talents/app/candidatures/' || NEW.id, jsonb_build_object('role', v_role));
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION agental_notify_draft_insert() FROM PUBLIC;
