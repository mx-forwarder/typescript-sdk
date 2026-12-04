#!/usr/bin/env bash
# The SDK flow with plain HTTP: create a test inbox, send to a tag, wait, read the OTP code.
# Needs curl and jq. MXF_API_KEY: a key with role member or higher. MXF_INBOX_ID: optional.
set -euo pipefail

API="${MXF_BASE_URL:-https://mx-forwarder.com}"
AUTH=(-H "Authorization: Bearer ${MXF_API_KEY:?set MXF_API_KEY}")

if [[ -n "${MXF_INBOX_ID:-}" ]]; then
  INBOX=$(curl -sf "${AUTH[@]}" "$API/api/addresses/$MXF_INBOX_ID" | jq '.address | {id, email: "\(.local_part)@\(.domain)"}')
else
  INBOX=$(curl -sf "${AUTH[@]}" -H "Content-Type: application/json" -d '{"kind":"test","label":"curl example"}' "$API/api/addresses" | jq '.address')
fi
ID=$(jq -r .id <<<"$INBOX")
TAG="curl-$(date +%s)"
TO=$(jq -r --arg tag "$TAG" '.email | sub("@"; "+\($tag)@")' <<<"$INBOX")
OUT=$(mktemp)
trap 'rm -f "$OUT"' EXIT
# Epoch ms, 5 s early: the server compares it with its own receive time.
SINCE=$(( ($(date +%s) - 5) * 1000 ))
echo "inbox $ID, sending to $TO"

# Stand-in for your app: HTTP ingest. Real mail sent to $TO works the same way.
curl -sf "${AUTH[@]}" -H "Content-Type: application/json" \
  -d '{"from":"app@example.com","subject":"Verify your email","text":"Your verification code is 482913."}' \
  "$API/api/addresses/$ID/messages?tag=$TAG" >/dev/null

# One server wait lasts at most 25 s; on 408, ask again from the same since (ids dedupe).
for _ in 1 2 3; do
  STATUS=$(curl -s -o "$OUT" -w '%{http_code}' "${AUTH[@]}" \
    "$API/api/emails/wait?address_id=$ID&tag=$TAG&subject=Verify&since=$SINCE&timeout=25")
  if [[ "$STATUS" == 200 ]]; then
    echo "code: $(jq -r '.emails[0].codes[0]' "$OUT")"
    curl -sf -X DELETE "${AUTH[@]}" "$API/api/addresses/$ID/emails?tag=$TAG" | jq -c .
    exit 0
  fi
  [[ "$STATUS" == 408 ]] || { echo "wait failed: HTTP $STATUS $(cat "$OUT")" >&2; exit 1; }
  if jq -e .limit_reached "$OUT" >/dev/null; then
    echo "account at its $(jq -r .limit_reached "$OUT"): mail is being refused" >&2
    exit 1
  fi
done
echo "no email after 75 s" >&2
exit 1
