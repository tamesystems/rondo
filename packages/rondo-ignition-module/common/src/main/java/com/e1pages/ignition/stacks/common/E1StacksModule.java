package com.e1pages.ignition.stacks.common;

import com.inductiveautomation.perspective.common.api.BrowserResource;
import java.util.Set;

/** Shared module identifiers and mounted browser resource descriptors across Gateway & Designer. */
public final class E1StacksModule {

  public static final String MODULE_ID = "com.e1pages.ignition.stacks";
  public static final String URL_ALIAS = "e1-stacks";
  public static final String COMPONENT_TYPE = "e1.stacks.player";
  public static final String PALETTE_CATEGORY = "JD Edwards";
  public static final String PALETTE_NAME = "E1 Stack Player";

  public static final Set<BrowserResource> BROWSER_RESOURCES =
      Set.of(
          new BrowserResource(
              "e1-stacks-perspective-js",
              String.format("/res/%s/e1-stacks-perspective.umd.js", URL_ALIAS),
              BrowserResource.ResourceType.JS));

  private E1StacksModule() {}
}
