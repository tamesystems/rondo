package com.e1pages.ignition.stacks.gateway.compat81;

/**
 * Ignition 8.1 LTS compatibility reference shim ({@code javax.servlet.http.HttpServlet} +
 * {@code GatewayContext.getWebResourceManager().addServlet("e1-stacks", ...)}).
 *
 * <p>Ignition 8.3 uses Jakarta EE ({@code jakarta.servlet.*}) and {@code mountRouteHandlers(RouteGroup)}.
 * When building an 8.1 LTS matrix artifact via {@code gradle -PignitionTarget=8.1}, delegate
 * legacy {@code javax.servlet.http.HttpServlet} requests directly into the servlet-agnostic
 * {@code E1StacksRouteCore} controller (which holds 100% of the AIS proxy, SQLite WAL+FULL
 * checkpoints, station mutex leases, and CSRF validation logic with zero servlet-package coupling).
 */
public final class E1StacksLegacyServletAdapter {

  public static final String SERVLET_ALIAS = "e1-stacks";
  public static final String TARGET_IGNITION_LTS = "8.1.33";
  public static final String SERVLET_NAMESPACE = "javax.servlet.http";

  private E1StacksLegacyServletAdapter() {}
}
