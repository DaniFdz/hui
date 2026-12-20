/**
 * Gateway refusals stay distinct from connection failures, so offline reading never hides a rejected request. The
 * parsed JSON error body the gateway answered is kept beside its sentence, so a caller that has to tell one refusal
 * from another reads the `code` and the details it carried (the close route's `worktree-risk` risks, for one) instead
 * of matching prose. The body is optional: a refusal that answered no JSON carries none.
 */
export class GatewayHttpError extends Error {
  constructor(readonly status: number, message: string, readonly body?: unknown) {
    super(message);
    this.name = "GatewayHttpError";
  }
}

export function isConnectionFailure(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError");
}

export function isGatewayUnavailable(error: unknown): boolean {
  if (error instanceof GatewayHttpError) return [502, 503, 504].includes(error.status);
  return isConnectionFailure(error) || (error instanceof Error && error.cause !== undefined && error.cause !== error && isGatewayUnavailable(error.cause));
}
