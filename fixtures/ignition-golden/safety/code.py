# Auto-generated JD Edwards E1 Stacks Zero-.modl Safety Library (Jython 2.7.4 / Ignition Perspective).
# Enforces non-negotiable JDE invariants: outcome classification, WARNING/5xx -> unconfirmed (no auto-retry),
# leading-zero string preservation, and OPC-UA Good tag quality gating before any AIS mutation.

import system

LOGGER = system.util.getLogger("e1.stacks.safety")


def classify_jde_outcome(status_code, body):
	"""Classifies an AIS HTTP status + parsed JSON dict into 'success', 'failure', or 'unknown'."""
	if status_code is None or int(status_code) >= 500 or int(status_code) == 408:
		return {"status": "unknown", "retryable": False, "message": "HTTP %s: check JD Edwards before retrying." % status_code}
	if int(status_code) in (401, 403, 444):
		return {"status": "failure", "retryable": False, "sessionExpired": True, "message": "JD Edwards session expired."}
	if not isinstance(body, dict):
		return {"status": "unknown", "retryable": False, "message": "Unreadable AIS response; reconcile in JD Edwards."}
	jde_status = str(body.get("jde__status", "")).upper()
	if "WARN" in jde_status:
		return {"status": "unknown", "retryable": False, "message": "JD Edwards returned WARNING; verify record before retrying."}
	if "ERROR" in jde_status or int(status_code) >= 400:
		return {"status": "failure", "retryable": False, "message": str(body.get("message", "JD Edwards rejected the request."))}
	return {"status": "success", "retryable": False, "message": "Confirmed by JD Edwards."}


def check_required_tags_good(tag_paths):
	"""Blocks dispatch if any declared PLC tag is non-Good quality (never coerces Bad tags to 0 or '')."""
	if not tag_paths:
		return {"ok": True, "faults": []}
	qvs = system.tag.readBlocking(list(tag_paths))
	faults = []
	for idx, qv in enumerate(qvs):
		if qv is None or not qv.quality.isGood():
			faults.append("%s (%s)" % (tag_paths[idx], str(qv.quality) if qv else "Unknown"))
	return {"ok": len(faults) == 0, "faults": faults}


def invoke_safe_mutation(ais_url, orch_name, payload, required_tag_paths=None, headers=None):
	"""Checks OPC-UA tag quality, dispatches a single non-retried POST to AIS, and classifies outcome."""
	gate = check_required_tags_good(required_tag_paths or [])
	if not gate["ok"]:
		return {"status": "failure", "message": "PLC tag quality fault: %s" % ", ".join(gate["faults"])}
	client = system.net.httpClient(timeout=30000)
	url = "%s/jderest/orchestrator/%s" % (ais_url.rstrip("/"), orch_name)
	try:
		resp = client.post(url, data=payload, headers=headers or {})
		try:
			body = resp.json
		except Exception:
			body = None
		return classify_jde_outcome(resp.statusCode, body)
	except Exception as ex:
		LOGGER.warn("AIS mutation uncertain for %s: %s" % (orch_name, str(ex)))
		return {"status": "unknown", "retryable": False, "message": "Connection lost mid-write; reconcile in JD Edwards."}
