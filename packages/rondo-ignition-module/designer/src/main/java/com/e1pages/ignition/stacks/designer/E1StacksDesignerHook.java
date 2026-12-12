package com.e1pages.ignition.stacks.designer;

import com.e1pages.ignition.stacks.common.E1StackPlayerDescriptor;
import com.inductiveautomation.ignition.common.licensing.LicenseState;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.designer.model.AbstractDesignerModuleHook;
import com.inductiveautomation.ignition.designer.model.DesignerContext;
import com.inductiveautomation.perspective.designer.DesignerComponentRegistry;
import com.inductiveautomation.perspective.designer.api.PerspectiveDesignerInterface;

/**
 * Ignition 8.3 Designer hook registering {@code e1.stacks.player} inside Perspective's Designer
 * Component Palette under {@code JD Edwards}. Never dispatches live JDE calls in Designer mode.
 */
public final class E1StacksDesignerHook extends AbstractDesignerModuleHook {

  private static final LoggerEx LOG = LoggerEx.newBuilder().build(E1StacksDesignerHook.class);

  private DesignerComponentRegistry componentRegistry;

  @Override
  public void startup(DesignerContext context, LicenseState activationState) {
    PerspectiveDesignerInterface pdi = PerspectiveDesignerInterface.get(context);
    if (pdi == null) {
      LOG.warn("PerspectiveDesignerInterface unavailable; skipping e1.stacks.player registration.");
      return;
    }
    this.componentRegistry = pdi.getDesignerComponentRegistry();
    if (componentRegistry != null) {
      componentRegistry.registerComponent(E1StackPlayerDescriptor.DESCRIPTOR);
      LOG.info("Registered e1.stacks.player in Perspective Designer palette.");
    }
  }

  @Override
  public void shutdown() {
    if (componentRegistry != null) {
      componentRegistry.removeComponent(E1StackPlayerDescriptor.COMPONENT_ID);
      componentRegistry = null;
    }
  }
}
