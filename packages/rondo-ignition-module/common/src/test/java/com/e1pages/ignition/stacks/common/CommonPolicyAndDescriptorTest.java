package com.e1pages.ignition.stacks.common;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class CommonPolicyAndDescriptorTest {

  @Test
  void descriptorLoadsSchemaEventsAndBrowserBundle() {
    var desc = E1StackPlayerDescriptor.DESCRIPTOR;
    assertEquals("e1.stacks.player", desc.id());
    assertEquals("JD Edwards", desc.paletteCategory());
    assertEquals("E1 Stack Player", desc.name());
    assertNotNull(desc.schema());
    assertEquals(4, desc.events().size());
    assertTrue(
        desc.browserResources().stream()
            .anyMatch(r -> "/res/e1-stacks/e1-stacks-perspective.umd.js".equals(r.path)));
  }

  @Test
  void connectionProfileEnforcesHttpsAndPrefixAllowlist() {
    assertThrows(
        IllegalArgumentException.class,
        () ->
            new ConnectionProfileConfig(
                "prod",
                "http://ais.internal:9201",
                ConnectionProfileConfig.AuthMode.OIDC,
                "",
                "",
                30_000,
                10_000_000,
                false,
                "ORCH_",
                ""));

    ConnectionProfileConfig valid =
        new ConnectionProfileConfig(
            "prod",
            "https://ais.company.com:9201/",
            ConnectionProfileConfig.AuthMode.OIDC,
            "",
            "",
            25_000,
            4_000_000,
            false,
            "ORCH_MES_",
            "ORCH_MES_CATALOG",
            List.of("ORCH_MES_LOOKUP"));
    assertEquals("https://ais.company.com:9201", valid.baseUrl());
    assertTrue(valid.isOrchestrationAllowed("ORCH_MES_WO_COMPLETE"));
    assertFalse(valid.isOrchestrationAllowed("ORCH_HR_PAYROLL"));
    assertTrue(valid.isReadOnlyOrchestration("ORCH_MES_LOOKUP"));
    assertFalse(valid.isReadOnlyOrchestration("ORCH_MES_WO_COMPLETE"));
    assertFalse(valid.isReadOnlyOrchestration("ORCH_HR_LOOKUP"));

    ConnectionProfileConfig roundTrip = ConnectionProfileConfig.fromJson(valid.toJson());
    assertEquals(valid, roundTrip);

    ConnectionProfileConfig defaultReadOnly =
        ConnectionProfileConfig.fromJson(
            """
            {"profileId":"prod","baseUrl":"https://ais.company.com:9201","allowedOrchPrefix":"ORCH_"}
            """);
    assertTrue(defaultReadOnly.readOnlyOrchestrations().isEmpty());
    assertFalse(defaultReadOnly.isReadOnlyOrchestration("ORCH_LOOKUP"));

    assertThrows(
        IllegalArgumentException.class,
        () ->
            new ConnectionProfileConfig(
                "prod",
                "https://ais.company.com:9201",
                ConnectionProfileConfig.AuthMode.OIDC,
                "",
                "",
                25_000,
                4_000_000,
                false,
                "ORCH_",
                "",
                List.of(" ")));
  }

  @Test
  void tagAllowlistBlocksUndeclaredReadOnlyAndBadQualityTags() {
    TagAllowlistPolicy policy =
        new TagAllowlistPolicy(
            Map.of(
                "scaleWeight",
                new TagAllowlistPolicy.DeclaredTag(
                    "scaleWeight",
                    "[default]Line1/Scale/NetWeight",
                    TagAllowlistPolicy.TagMode.READ,
                    true),
                "completeAck",
                new TagAllowlistPolicy.DeclaredTag(
                    "completeAck",
                    "[default]Line1/MES/CompleteAck",
                    TagAllowlistPolicy.TagMode.WRITE,
                    false),
                "dynamicAck",
                new TagAllowlistPolicy.DeclaredTag(
                    "dynamicAck", "", TagAllowlistPolicy.TagMode.WRITE, false)));

    assertFalse(policy.authorizeWrite("rogueTag", Map.of()).allowed());
    assertFalse(policy.authorizeWrite("scaleWeight", Map.of()).allowed());

    var defaultWrite = policy.authorizeWrite("completeAck", Map.of());
    assertTrue(defaultWrite.allowed());
    assertEquals("[default]Line1/MES/CompleteAck", defaultWrite.resolvedTagPath());

    var mismatchedOverride =
        policy.authorizeWrite(
            "completeAck", Map.of("completeAck", "[default]Line2/MES/CompleteAck"));
    assertFalse(mismatchedOverride.allowed());

    var claimedMismatch =
        policy.authorizeWrite(
            "completeAck", Map.of(), "[default]Line2/MES/CompleteAck");
    assertFalse(claimedMismatch.allowed());

    var dynamicWrite =
        policy.authorizeWrite(
            "dynamicAck",
            Map.of("dynamicAck", "[default]Line2/MES/CompleteAck"),
            "[default]Line2/MES/CompleteAck");
    assertTrue(dynamicWrite.allowed());
    assertEquals("[default]Line2/MES/CompleteAck", dynamicWrite.resolvedTagPath());

    assertTrue(policy.verifyMutationInputQualities(Map.of("scaleWeight", "Good")).allowed());
    assertTrue(policy.verifyMutationInputQualities(Map.of("scaleWeight", 192)).allowed());
    assertFalse(policy.verifyMutationInputQualities(Map.of("scaleWeight", 2)).allowed());
    assertFalse(policy.verifyMutationInputQualities(Map.of("scaleWeight", 200)).allowed());
    assertFalse(policy.verifyMutationInputQualities(Map.of("scaleWeight", 201)).allowed());
    assertFalse(policy.verifyMutationInputQualities(Map.of("scaleWeight", 202)).allowed());
    assertFalse(
        policy.verifyMutationInputQualities(Map.of("scaleWeight", "Good_Provisional")).allowed());
    assertFalse(
        policy.verifyMutationInputQualities(Map.of("scaleWeight", "Good_WritePending")).allowed());
    assertFalse(
        policy.verifyMutationInputQualities(Map.of("scaleWeight", "Good_Initial")).allowed());
    assertFalse(
        policy.verifyMutationInputQualities(Map.of("scaleWeight", "Good_LocalOverride")).allowed());
    assertFalse(policy.verifyMutationInputQualities(Map.of("scaleWeight", "Bad_Stale")).allowed());
    assertFalse(policy.verifyMutationInputQualities(Map.of("scaleWeight", "Uncertain")).allowed());
    assertFalse(policy.verifyMutationInputQualities(Map.of()).allowed());

    // Fail-closed unconfigured policy blocks mutations.
    TagAllowlistPolicy unconfigured = TagAllowlistPolicy.unconfigured("Missing tags policy.");
    assertFalse(unconfigured.isConfigured());
    assertFalse(unconfigured.verifyMutationInputQualities(Map.of()).allowed());

    // SourceTimestamp staleness & PLC heartbeat enforcement.
    long nowMs = 1_700_000_050_000L;
    TagAllowlistPolicy freshnessPolicy =
        new TagAllowlistPolicy(
            Map.of(
                "scaleWeight",
                new TagAllowlistPolicy.DeclaredTag(
                    "scaleWeight", "[default]Scale", TagAllowlistPolicy.TagMode.READ, true, 5_000L, false),
                "plcHb",
                new TagAllowlistPolicy.DeclaredTag(
                    "plcHb", "[default]HB", TagAllowlistPolicy.TagMode.READ, true, 3_000L, true)));
    assertTrue(
        freshnessPolicy
            .verifyMutationInputQualities(
                Map.of(
                    "scaleWeight", new TagAllowlistPolicy.TagReading(192, nowMs - 1_000L, 42.5),
                    "plcHb", new TagAllowlistPolicy.TagReading(192, nowMs - 500L, true)),
                nowMs)
            .allowed());
    assertFalse(
        freshnessPolicy
            .verifyMutationInputQualities(
                Map.of(
                    "scaleWeight", new TagAllowlistPolicy.TagReading(192, nowMs - 10_000L, 42.5),
                    "plcHb", new TagAllowlistPolicy.TagReading(192, nowMs - 500L, true)),
                nowMs)
            .allowed());
    assertFalse(
        freshnessPolicy
            .verifyMutationInputQualities(
                Map.of(
                    "scaleWeight", new TagAllowlistPolicy.TagReading(192, nowMs - 1_000L, 42.5),
                    "plcHb", new TagAllowlistPolicy.TagReading(192, nowMs - 500L, false)),
                nowMs)
            .allowed());
  }
}
