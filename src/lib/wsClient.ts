import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import { apiFetch, getAuthToken, SINGLE_DEVICE_LOGOUT_MSG } from './api.ts';
import type { AuthSession, UserRole } from '../types.ts';

export type WsMessageHandler = (msg: Record<string, unknown>) => void;

class RealtimeSocketManager {
  private ws: WebSocket | null = null;
  private listeners = new Set<WsMessageHandler>();
  private reconnectTimer: number | null = null;
  private sessionCheckTimer: number | null = null;
  private joinedExamId: string | null = null;
  private closedManually = false;
  private openedOnce = false;
  private wsFailures = 0;
  private fallbackActive = false;
  private wsSupported = true;
  private sbSubscribed = false;
  private pendingPayloads: Record<string, unknown>[] = [];

  private currentUserId: string | null = null;
  private currentRole: UserRole | null = null;
  private currentSessionToken: string | null = null;
  private supabasePublic: { url: string; anonKey: string } | null = null;
  private sbClient: SupabaseClient | null = null;
  private sbClientUrl: string | null = null;
  private sbChannel: RealtimeChannel | null = null;
  private sbDbChannel: RealtimeChannel | null = null;

  private ensureSupabaseClient(
    pub: { url: string; anonKey: string },
    supabaseSession?: { access_token: string; refresh_token: string } | null,
  ): SupabaseClient | null {
    try {
      if (!this.sbClient || this.sbClientUrl !== pub.url) {
        this.sbClient = createClient(pub.url, pub.anonKey, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            storageKey: 'ec_supabase_auth_v1',
          },
        });
        this.sbClientUrl = pub.url;
      }
      if (supabaseSession?.access_token && supabaseSession?.refresh_token) {
        void this.sbClient.auth.setSession({
          access_token: supabaseSession.access_token,
          refresh_token: supabaseSession.refresh_token,
        });
      }
      return this.sbClient;
    } catch {
      return null;
    }
  }

  private setupDatabaseRealtimeListeners(): void {
    if (!this.supabasePublic?.url || !this.supabasePublic?.anonKey || !this.currentUserId) return;
    const client = this.ensureSupabaseClient(this.supabasePublic);
    if (!client || this.sbDbChannel) return;

    const userId = this.currentUserId;
    const channel = client.channel(`ec-db-watch-${userId}`);

    // Immediate single-device token enforcement on profiles.active_session_token changes
    channel.on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'profiles',
        filter: `id=eq.${userId}`,
      },
      (payload) => {
        const updated = payload.new as { active_session_token?: string } | null;
        if (
          updated?.active_session_token &&
          this.currentSessionToken &&
          updated.active_session_token !== this.currentSessionToken
        ) {
          this.emitToListeners({
            type: 'session:invalidated',
            reason: SINGLE_DEVICE_LOGOUT_MSG,
          });
        }
      },
    );

    // Push real-time proctor warnings cleanly on serverless deployments
    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'proctor_warnings',
      },
      (payload) => {
        const row = payload.new as Record<string, unknown> | null;
        if (!row) return;
        this.emitToListeners({
          type: 'proctor:warning',
          examId: row.exam_id,
          studentId: row.student_id,
          warning: row,
        });
      },
    );

    channel.on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'proctor_warnings',
      },
      (payload) => {
        const row = payload.new as Record<string, unknown> | null;
        if (!row) return;
        this.emitToListeners({
          type: 'proctor:warning_ack',
          examId: row.exam_id,
          studentId: row.student_id,
          warning: row,
        });
      },
    );

    // Push doubts attachments & messages cleanly
    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'doubts',
      },
      (payload) => {
        const row = payload.new as Record<string, unknown> | null;
        if (!row) return;
        this.emitToListeners({
          type: 'doubt:new',
          message: row,
        });
      },
    );

    // Push per-student late-submission overrides and individual/group result returns cleanly
    channel.on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'exam_student_assignments',
      },
      (payload) => {
        const row = payload.new as Record<string, unknown> | null;
        if (!row) return;
        const targetStudentId = typeof row.student_id === 'string' ? row.student_id : null;
        if (this.currentRole === 'student' && targetStudentId && targetStudentId !== userId) {
          return;
        }
        this.emitToListeners({
          type: 'exam:late_override',
          examId: row.exam_id,
          studentId: targetStudentId,
          assignment: row,
        });
        if (row.result_returned === true) {
          this.emitToListeners({
            type: 'exam:results_returned',
            examId: row.exam_id,
            studentId: targetStudentId,
          });
        }
      },
    );

    channel.on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'exam_groups',
      },
      (payload) => {
        const row = payload.new as Record<string, unknown> | null;
        if (!row) return;
        if (row.results_returned === true) {
          this.emitToListeners({
            type: 'exam:results_returned',
            examId: row.exam_id,
            groupId: row.id,
          });
        }
      },
    );

    channel.subscribe();
    this.sbDbChannel = channel;
  }

  connect(session?: AuthSession): void {
    if (session) {
      this.currentUserId = session.user.id;
      this.currentRole = session.user.role;
      this.currentSessionToken = session.sessionToken || null;
      this.supabasePublic = session.supabasePublic ?? null;
      this.wsSupported = session.wsSupported !== false;

      if (this.supabasePublic?.url && this.supabasePublic?.anonKey) {
        this.ensureSupabaseClient(this.supabasePublic, session.supabaseSession ?? null);
        this.setupDatabaseRealtimeListeners();
      }
    }

    const token = getAuthToken();
    if (!token) return;
    if (!this.wsSupported) {
      this.closedManually = false;
      this.enableServerlessFallback();
      return;
    }
    if (this.fallbackActive) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.closedManually = false;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
    const socket = new WebSocket(wsUrl);
    this.ws = socket;

    socket.onopen = () => {
      this.openedOnce = true;
      this.wsFailures = 0;
      if (this.joinedExamId) {
        this.send({ type: 'room:join', examId: this.joinedExamId });
      }
      this.flushPendingPayloads();
    };

    socket.onmessage = (event) => {
      try {
        const parsed = JSON.parse(String(event.data)) as Record<string, unknown>;
        if (parsed.type === 'session:invalidated') {
          this.emitToListeners({
            ...parsed,
            reason: SINGLE_DEVICE_LOGOUT_MSG,
          });
          return;
        }
        this.emitToListeners(parsed);
      } catch {
        // ignore
      }
    };

    socket.onclose = (event) => {
      this.ws = null;
      if (event.code === 4001) {
        this.pendingPayloads = [];
        this.emitToListeners({
          type: 'session:invalidated',
          reason: SINGLE_DEVICE_LOGOUT_MSG,
        });
        return;
      }

      if (this.closedManually || !getAuthToken()) return;

      if (!this.openedOnce) {
        this.wsFailures += 1;
        // On serverless deployments (e.g., Vercel), /ws upgrades are unsupported.
        // Switch cleanly to Supabase Realtime Broadcast + DB changes + session heartbeat.
        if (this.wsFailures >= 2) {
          this.enableServerlessFallback();
          return;
        }
      }

      this.reconnectTimer = window.setTimeout(() => this.connect(), 1200);
    };
  }

  private emitToListeners(msg: Record<string, unknown>): void {
    for (const fn of this.listeners) {
      fn(msg);
    }
  }

  private enrichPayload(payload: Record<string, unknown>): Record<string, unknown> {
    if (payload.type === 'webrtc:signal' || payload.type === 'webrtc:student_ready') {
      return {
        ...payload,
        fromUserId: this.currentUserId,
        fromRole: this.currentRole,
      };
    }
    return payload;
  }

  private flushPendingPayloads(): void {
    if (this.pendingPayloads.length === 0) return;
    const queued = [...this.pendingPayloads];
    this.pendingPayloads = [];
    for (const item of queued) {
      this.send(item);
    }
  }

  private enqueuePayload(payload: Record<string, unknown>): void {
    if (this.pendingPayloads.length >= 40) {
      this.pendingPayloads.shift();
    }
    this.pendingPayloads.push(payload);
  }

  private enableServerlessFallback(): void {
    if (this.fallbackActive || this.closedManually) return;
    this.fallbackActive = true;
    this.sbSubscribed = false;

    if (this.supabasePublic?.url && this.supabasePublic?.anonKey) {
      try {
        const client = this.ensureSupabaseClient(this.supabasePublic);
        if (client) {
          this.setupDatabaseRealtimeListeners();
          const channel = client.channel('exam-centre-realtime', {
            config: { broadcast: { self: false } },
          });
          channel
            .on('broadcast', { event: 'ws_event' }, ({ payload }) => {
              if (!payload || typeof payload !== 'object') return;
              const msg = payload as Record<string, unknown>;
              if (
                msg.type === 'session:invalidated' &&
                typeof msg.targetUserId === 'string' &&
                msg.targetUserId === this.currentUserId &&
                typeof msg.newSessionToken === 'string' &&
                msg.newSessionToken !== this.currentSessionToken
              ) {
                this.emitToListeners({
                  type: 'session:invalidated',
                  reason: SINGLE_DEVICE_LOGOUT_MSG,
                });
                return;
              }
              if (typeof msg.targetUserId === 'string' && msg.targetUserId !== this.currentUserId) {
                return;
              }
              if (Array.isArray(msg.targetRoles)) {
                if (!this.currentRole || !msg.targetRoles.includes(this.currentRole)) {
                  return;
                }
              }
              this.emitToListeners(msg);
            })
            .subscribe((status) => {
              if (status === 'SUBSCRIBED') {
                this.sbSubscribed = true;
                this.flushPendingPayloads();
              }
            });
          this.sbChannel = channel;
        }
      } catch {
        // ignore if Realtime fails to initialize
      }
    }

    if (this.sessionCheckTimer === null) {
      this.sessionCheckTimer = window.setInterval(() => {
        if (!getAuthToken() || this.closedManually) return;
        apiFetch('/api/auth/me').catch(() => {
          // 401 SESSION_INVALIDATED is handled inside apiFetch
        });
      }, 12_000);
    }
  }

  announceNewSession(session: AuthSession): void {
    if (!session.supabasePublic?.url || !session.supabasePublic?.anonKey || !session.sessionToken) {
      return;
    }
    const client = this.ensureSupabaseClient(session.supabasePublic, session.supabaseSession ?? null);
    if (!client) return;
    try {
      const ch = client.channel('exam-centre-realtime', {
        config: { broadcast: { self: false } },
      });
      ch.subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          ch.send({
            type: 'broadcast',
            event: 'ws_event',
            payload: {
              type: 'session:invalidated',
              targetUserId: session.user.id,
              newSessionToken: session.sessionToken,
              reason: SINGLE_DEVICE_LOGOUT_MSG,
            },
          }).finally(() => {
            client.removeChannel(ch).catch(() => {});
          });
        }
      });
    } catch {
      // ignore
    }
  }

  disconnect(signOutSupabase = false): void {
    this.closedManually = true;
    this.joinedExamId = null;
    this.openedOnce = false;
    this.wsFailures = 0;
    this.fallbackActive = false;
    this.wsSupported = true;
    this.sbSubscribed = false;
    this.pendingPayloads = [];
    this.currentUserId = null;
    this.currentRole = null;
    this.currentSessionToken = null;

    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sessionCheckTimer !== null) {
      clearInterval(this.sessionCheckTimer);
      this.sessionCheckTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    if (this.sbChannel && this.sbClient) {
      this.sbClient.removeChannel(this.sbChannel).catch(() => {});
      this.sbChannel = null;
    }
    if (this.sbDbChannel && this.sbClient) {
      this.sbClient.removeChannel(this.sbDbChannel).catch(() => {});
      this.sbDbChannel = null;
    }
    if (signOutSupabase && this.sbClient) {
      this.sbClient.auth.signOut().catch(() => {});
    }
  }

  isNativeWsOpen(): boolean {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  isServerlessMode(): boolean {
    return this.fallbackActive || !this.wsSupported;
  }

  joinExamRoom(examId: string): void {
    this.joinedExamId = examId;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'room:join', examId }));
    }
  }

  send(payload: Record<string, unknown>): void {
    if (this.closedManually) return;

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return;
    }

    if (this.fallbackActive && this.sbChannel && this.sbSubscribed) {
      this.sbChannel
        .send({
          type: 'broadcast',
          event: 'ws_event',
          payload: this.enrichPayload(payload),
        })
        .catch(() => {});
      return;
    }

    // Buffer signaling messages while WebSocket or Supabase Realtime channel is still connecting
    if (getAuthToken()) {
      this.enqueuePayload(payload);
    }
  }

  /**
   * Relays REST-triggered events (doubts, proctor updates, submissions, results, warnings)
   * via Supabase Realtime Broadcast only when native /ws WebSockets are unavailable.
   */
  broadcastFallback(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return;
    }
    if (this.fallbackActive && this.sbChannel && this.sbSubscribed) {
      this.sbChannel
        .send({
          type: 'broadcast',
          event: 'ws_event',
          payload: this.enrichPayload(payload),
        })
        .catch(() => {});
    } else if (this.fallbackActive) {
      this.enqueuePayload(payload);
    }
  }

  subscribe(handler: WsMessageHandler): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }
}

export const wsClient = new RealtimeSocketManager();
