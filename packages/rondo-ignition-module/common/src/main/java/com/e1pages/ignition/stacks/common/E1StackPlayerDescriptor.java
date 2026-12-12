package com.e1pages.ignition.stacks.common;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.jsonschema.JsonSchema;
import com.inductiveautomation.perspective.common.api.ComponentDescriptor;
import com.inductiveautomation.perspective.common.api.ComponentDescriptorImpl;
import com.inductiveautomation.perspective.common.api.ComponentEventDescriptor;
import java.io.InputStream;
import java.util.List;
import java.util.Objects;

/** Perspective Designer & Gateway descriptor for the {@code e1.stacks.player} component. */
public final class E1StackPlayerDescriptor {

  public static final String COMPONENT_ID = E1StacksModule.COMPONENT_TYPE;

  public static final JsonSchema SCHEMA = loadPropsSchema();

  public static final List<ComponentEventDescriptor> EVENTS =
      List.of(
          new ComponentEventDescriptor(
              "onMutationSuccess",
              "Fired after a JD Edwards orchestration mutation settles with confirmed success.",
              null),
          new ComponentEventDescriptor(
              "onMutationFailure",
              "Fired when a JD Edwards orchestration mutation returns a clean validation/business error.",
              null),
          new ComponentEventDescriptor(
              "onMutationUnconfirmed",
              "Fired when a JD Edwards mutation outcome is uncertain (timeout, 5xx, WARNING) and requires reconciliation.",
              null),
          new ComponentEventDescriptor(
              "onCardChanged",
              "Fired when the active Stack card navigates to a new cardId.",
              null));

  public static final ComponentDescriptor DESCRIPTOR =
      ComponentDescriptorImpl.ComponentBuilder.newBuilder()
          .setPaletteCategory(E1StacksModule.PALETTE_CATEGORY)
          .setId(COMPONENT_ID)
          .setModuleId(E1StacksModule.MODULE_ID)
          .setSchema(SCHEMA)
          .setName(E1StacksModule.PALETTE_NAME)
          .setDefaultMetaName("E1StackPlayer")
          .setDefaultProps(buildDefaultProps())
          .setEvents(EVENTS)
          .setResources(E1StacksModule.BROWSER_RESOURCES)
          .addPaletteEntry(
              "",
              E1StacksModule.PALETTE_NAME,
              "Runs validated JD Edwards EnterpriseOne Stacks with Gateway AIS proxy, durable checkpoints, and PLC tag bindings.",
              null,
              buildDefaultProps())
          .build();

  private E1StackPlayerDescriptor() {}

  private static JsonSchema loadPropsSchema() {
    InputStream stream = E1StackPlayerDescriptor.class.getResourceAsStream("/props.schema.json");
    Objects.requireNonNull(stream, "Missing /props.schema.json resource on classpath.");
    return JsonSchema.parse(stream);
  }

  private static JsonObject buildDefaultProps() {
    JsonObject props = new JsonObject();
    props.addProperty("mode", "baked");
    props.addProperty("stackId", "");
    props.addProperty("bakedSpec", "");
    props.addProperty("viewport", "hmi");
    props.addProperty("theme", "light");
    props.addProperty("connectionProfile", "default");
    props.addProperty("stationKey", "hmi-station");
    props.addProperty("basePath", "/data/" + E1StacksModule.URL_ALIAS);
    props.addProperty("gatewayConnected", true);
    props.add("tagInputs", new JsonObject());
    props.add("tagOutputs", new JsonObject());
    return props;
  }
}
