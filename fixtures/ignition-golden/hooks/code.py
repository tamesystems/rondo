# -*- coding: utf-8 -*-
# Auto-generated JD Edwards E1 Stacks Perspective event hooks (Ignition 8.3).
# Customize these functions to drive plant-floor stack lights, alarm journals, or MES audit logs.

import system

LOGGER = system.util.getLogger("e1.stacks.hooks")


def handle_mutation_success(component, event):
	"""Called after JD Edwards confirms a write orchestration succeeded."""
	orch = event.get("orchestration", "")
	LOGGER.info("JDE mutation confirmed: %s (%s ms)" % (orch, event.get("durationMs", 0)))


def handle_mutation_unconfirmed(component, event):
	"""Called when a JDE write settles to Unconfirmed (HTTP 5xx, timeout, or WARNING)."""
	orch = event.get("orchestration", "")
	LOGGER.warn(u"JDE mutation UNCONFIRMED — operator reconciliation required: %s" % orch)


def handle_mutation_failure(component, event):
	"""Called when JD Edwards rejects a write or OPC-UA tag quality gate blocks dispatch."""
	orch = event.get("orchestration", "")
	LOGGER.warn(u"JDE mutation rejected/blocked: %s — %s" % (orch, event.get("message", "")))
