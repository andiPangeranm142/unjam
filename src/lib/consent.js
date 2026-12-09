// Forge user-consent errors (NEEDS_AUTHENTICATION_ERR).
//
// When an asUser product call cannot be authorized, the Forge proxy
// answers with the NEEDS_AUTHENTICATION_ERR signal and @forge/api throws
// an error named NEEDS_AUTHENTICATION_ERR ("Authentication Required").
// It happens when the user has not consented to the app acting as them,
// or when the call needs a scope that is missing from the consent grant
// (for example, creating a project needs manage:jira-configuration,
// which Unjam does not declare).
//
// Forge only shows the "Allow access" consent prompt when a function
// invocation itself fails with that error. Any catch that converts it
// into a returned { error } object or a degraded note swallows the
// prompt, so the user only ever sees a dead error message. Every catch
// between an asUser product call and the resolver must therefore let
// this one error through untouched. All other errors keep their
// existing handling.

export const NEEDS_AUTHENTICATION_ERR = 'NEEDS_AUTHENTICATION_ERR';

// Re-throw the error unchanged when it is a Forge consent error, so the
// invocation fails with it and Forge can prompt the user. No-op for
// every other error, including null and undefined.
export function throwIfNeedsAuth(err) {
  if (err?.name === NEEDS_AUTHENTICATION_ERR) throw err;
}
