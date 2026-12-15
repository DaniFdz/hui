/**
 * Lit controller for HUI's MCP connectors: loads the live snapshot, drives CRUD/probe/OAuth mutations,
 * and polls while an OAuth sign-in is pending or a connector is still connecting (one request in flight at a time).
 */
import type { ReactiveController, ReactiveControllerHost } from "lit";
import {
  cancelConnectorOAuth,
  createConnector,
  deleteConnector,
  fetchConnectors,
  probeConnector,
  signOutConnectorOAuth,
  startConnectorOAuth,
  submitConnectorOAuthRedirect,
  updateConnector,
  type ConnectorInput,
  type ConnectorLogin,
  type ConnectorPatch,
  type ConnectorView,
} from "../api/connectors.ts";

const POLL_MS = 2_000;

export class ConnectorsController implements ReactiveController {
  readonly #host: ReactiveControllerHost;
  readonly #enabled: () => boolean;
  connectors: ConnectorView[] = [];
  login: ConnectorLogin | undefined;
  loading = false;
  loaded = false;
  error = "";
  notice = "";
  busyIds = new Set<string>();
  #request = 0;
  #pollTimer: number | undefined;
  #polling = false;
  #connected = false;

  constructor(host: ReactiveControllerHost, enabled: () => boolean = () => true) {
    this.#host = host;
    this.#enabled = enabled;
    host.addController(this);
  }

  hostConnected(): void {
    this.#connected = true;
    if (!this.#enabled()) return;
    if (!this.loaded) void this.load();
    else this.#syncPoll();
  }

  hostDisconnected(): void {
    this.#connected = false;
    this.#stopPoll();
  }

  async load(silent = false): Promise<void> {
    const request = ++this.#request;
    if (!silent) {
      this.loading = true;
      this.error = "";
      this.#host.requestUpdate();
    }
    try {
      const snapshot = await fetchConnectors();
      if (request !== this.#request) return;
      this.connectors = snapshot.connectors;
      this.login = snapshot.login;
      this.loaded = true;
      this.#syncPoll();
    } catch (error) {
      if (request !== this.#request) return;
      if (!silent) this.error = error instanceof Error ? error.message : "Connectors could not be loaded.";
    } finally {
      if (request === this.#request) {
        this.loading = false;
        this.#host.requestUpdate();
      }
    }
  }

  async create(input: ConnectorInput): Promise<ConnectorView | undefined> {
    this.error = "";
    this.notice = "";
    this.#host.requestUpdate();
    try {
      const created = await createConnector(input);
      this.connectors = [...this.connectors, created];
      this.notice = `Added connector “${created.name}”.`;
      this.#host.requestUpdate();
      this.#syncPoll();
      // Probe right away in background so tools and status populate.
      void this.probe(created.id, true);
      return created;
    } catch (error) {
      this.error = error instanceof Error ? error.message : "Could not create connector.";
      this.#host.requestUpdate();
      return undefined;
    }
  }

  async update(id: string, patch: ConnectorPatch): Promise<ConnectorView | undefined> {
    return this.#withBusy(id, async () => {
      const updated = await updateConnector(id, patch);
      this.#replace(updated);
      this.#syncPoll();
      return updated;
    }, "Could not update connector.");
  }

  async remove(id: string): Promise<boolean> {
    const result = await this.#withBusy(id, async () => {
      await deleteConnector(id);
      this.connectors = this.connectors.filter((c) => c.id !== id);
      if (this.login?.connectorId === id) this.login = undefined;
      this.notice = "Connector removed.";
      this.#syncPoll();
      return true;
    }, "Could not remove connector.");
    return result === true;
  }

  async probe(id: string, quiet = false): Promise<ConnectorView | undefined> {
    return this.#withBusy(id, async () => {
      const updated = await probeConnector(id);
      this.#replace(updated);
      this.#syncPoll();
      if (!quiet) {
        this.notice = updated.state === "connected"
          ? `Connected to “${updated.name}” (${updated.tools.length} tool${updated.tools.length === 1 ? "" : "s"}).`
          : updated.state === "needs-auth"
            ? updated.error || `“${updated.name}” requires sign-in.`
            : updated.error || `Probe finished (${updated.state}).`;
      }
      return updated;
    }, "Could not probe connector.");
  }

  async startOAuth(id: string): Promise<ConnectorLogin | undefined> {
    return this.#withBusy(id, async () => {
      const login = await startConnectorOAuth(id);
      this.login = login;
      if (login.phase === "pending") this.#syncPoll();
      else {
        if (login.phase === "complete" && login.message) this.notice = login.message;
        await this.load(true);
      }
      return login;
    }, "Could not start OAuth sign-in.");
  }

  async submitOAuthRedirect(loginId: string, redirectUrl: string): Promise<ConnectorLogin | undefined> {
    this.error = "";
    this.notice = "";
    this.#host.requestUpdate();
    try {
      const login = await submitConnectorOAuthRedirect(loginId, redirectUrl);
      this.login = login;
      if (login.phase !== "pending") await this.load(true);
      else this.#syncPoll();
      this.#host.requestUpdate();
      return login;
    } catch (error) {
      this.error = error instanceof Error ? error.message : "Could not complete OAuth sign-in.";
      this.#host.requestUpdate();
      return undefined;
    }
  }

  async cancelOAuth(loginId: string): Promise<void> {
    this.error = "";
    this.#host.requestUpdate();
    try {
      await cancelConnectorOAuth(loginId);
      this.#stopPoll();
      await this.load(true);
    } catch (error) {
      this.error = error instanceof Error ? error.message : "Could not cancel sign-in.";
      this.#host.requestUpdate();
    }
  }

  async signOutOAuth(id: string): Promise<ConnectorView | undefined> {
    return this.#withBusy(id, async () => {
      const updated = await signOutConnectorOAuth(id);
      this.#replace(updated);
      this.#syncPoll();
      this.notice = `Signed out of “${updated.name}”.`;
      return updated;
    }, "Could not sign out.");
  }

  #replace(updated: ConnectorView): void {
    const exists = this.connectors.some((c) => c.id === updated.id);
    this.connectors = exists
      ? this.connectors.map((c) => (c.id === updated.id ? updated : c))
      : [...this.connectors, updated];
  }

  async #withBusy<T>(id: string, fn: () => Promise<T>, fallbackError: string): Promise<T | undefined> {
    this.error = "";
    this.busyIds = new Set([...this.busyIds, id]);
    this.#host.requestUpdate();
    try {
      return await fn();
    } catch (error) {
      this.error = error instanceof Error ? error.message : fallbackError;
      return undefined;
    } finally {
      const next = new Set(this.busyIds);
      next.delete(id);
      this.busyIds = next;
      this.#host.requestUpdate();
    }
  }

  #shouldPoll(): boolean {
    return this.login?.phase === "pending" || this.connectors.some((connector) => connector.state === "connecting");
  }

  #syncPoll(): void {
    if (this.#connected && this.#shouldPoll()) this.#schedulePoll();
    else this.#stopPoll();
  }

  #schedulePoll(): void {
    if (!this.#connected || this.#pollTimer !== undefined) return;
    this.#pollTimer = window.setTimeout(() => {
      this.#pollTimer = undefined;
      if (!this.#connected || this.#polling || !this.#shouldPoll()) return;
      this.#polling = true;
      void this.load(true).finally(() => {
        this.#polling = false;
        this.#syncPoll();
      });
    }, POLL_MS);
  }

  #stopPoll(): void {
    if (this.#pollTimer !== undefined) {
      window.clearTimeout(this.#pollTimer);
      this.#pollTimer = undefined;
    }
  }
}
