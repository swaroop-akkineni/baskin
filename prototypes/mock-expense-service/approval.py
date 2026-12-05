"""Decide a reviewed USD expense locally or send it to a configured agent."""

import http.client
import json
import os
from urllib.parse import urlsplit


MOCK_LIMITS = {"wellness": 7500, "gym": 10000, "education": 25000}
_RESPONSE_LIMIT = 16 * 1024
_TIMEOUT = 10


class AgentError(Exception):
    """No usable decision was received. The expense may be retried."""


def decide(expense: dict) -> dict:
    """Return a decision and reason for a validated, reviewed expense."""
    category, amount = expense["category"], expense["amount_cents"]
    if (category not in MOCK_LIMITS or expense["currency"] != "USD"
            or type(amount) is not int or amount <= 0):
        raise ValueError("Expected a supported category and a positive USD amount in cents.")

    url = os.environ.get("APPROVAL_AGENT_URL")
    if not url:
        limit = MOCK_LIMITS[category]
        approved = amount <= limit
        comparison = "within" if approved else "above"
        return {
            "decision": "approved" if approved else "denied",
            "reason": f"The amount is {comparison} the ${limit / 100:.2f} {category} demo limit per expense.",
        }

    try:
        target = urlsplit(url)
        if (target.scheme not in ("http", "https") or not target.hostname
                or target.username is not None or target.fragment):
            raise ValueError("Invalid agent URL")
        connection_type = (http.client.HTTPSConnection if target.scheme == "https"
                           else http.client.HTTPConnection)
        conn = connection_type(target.hostname, target.port, timeout=_TIMEOUT)
        try:
            path = target.path or "/"
            if target.query:
                path += "?" + target.query
            headers = {
                "Content-Type": "application/json",
                "Accept": "application/json",
                "Idempotency-Key": expense["expense_id"],
            }
            token = os.environ.get("APPROVAL_AGENT_TOKEN")
            if token:
                headers["Authorization"] = "Bearer " + token
            # Direct requests never forward the token or receipt to a redirect.
            conn.request("POST", path, json.dumps(expense).encode("utf-8"), headers)
            response = conn.getresponse()
            if not 200 <= response.status < 300:
                raise AgentError(f"The approval agent returned HTTP {response.status}. No decision was saved.")
            raw = response.read(_RESPONSE_LIMIT + 1)
        finally:
            conn.close()
    except (OSError, ValueError, http.client.HTTPException) as exc:
        raise AgentError("Could not contact the approval agent. Check its URL and availability.") from exc

    if len(raw) > _RESPONSE_LIMIT:
        raise AgentError("The approval agent response was too large.")
    try:
        result = json.loads(raw.decode("utf-8"))
        if not isinstance(result, dict) or result.get("decision") not in ("approved", "denied"):
            raise ValueError
        reason = result.get("reason")
        if not isinstance(reason, str) or not reason.strip():
            raise ValueError
        reason.encode("utf-8")  # Reject unpaired surrogates before saving to SQLite.
    except (ValueError, RecursionError) as exc:
        raise AgentError("The approval agent must return an approved or denied decision and a reason.") from exc
    return {"decision": result["decision"], "reason": reason.strip()}
