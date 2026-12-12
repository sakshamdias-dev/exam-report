import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { createExpressApp } from './src/server/app.ts';
import { verifyAuthToken } from './src/server/auth.ts';
import { verifyActiveSession } from './src/server/db.ts';
import type { UserRole } from './src/types.ts';

interface AuthedWebSocket extends WebSocket {
  userId?: string;
  role?: UserRole;
  sessionToken?: string;
  examId?: string;
}

const PORT = Number(process.env.PORT || 3000);
const socketsByUser = new Map<string, Set<AuthedWebSocket>>();

function sendWs(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastToUser(userId: string, payload: Record<string, unknown>): void {
  const set = socketsByUser.get(userId);
  if (!set) return;
  for (const sock of set) {
    sendWs(sock, payload);
  }
}

function broadcastToRoles(roles: UserRole[], payload: Record<string, unknown>, examId?: string): void {
  for (const set of socketsByUser.values()) {
    for (const sock of set) {
      if (sock.role && roles.includes(sock.role)) {
        if (!examId || !sock.examId || sock.examId === examId) {
          sendWs(sock, payload);
        }
      }
    }
  }
}

function invalidateOlderSessions(userId: string, newSessionToken: string): void {
  const set = socketsByUser.get(userId);
  if (!set) return;
  for (const sock of set) {
    if (sock.sessionToken !== newSessionToken) {
      sendWs(sock, {
        type: 'session:invalidated',
        reason: 'Signed in from another device or browser session.',
      });
      setTimeout(() => {
        try {
          sock.close(4001, 'Session superseded');
        } catch {
          // ignore
        }
      }, 150);
    }
  }
}

async function startServer(): Promise<void> {
  const app = createExpressApp({
    broadcastToUser,
    broadcastToRoles,
    invalidateOlderSessions,
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', async (ws: AuthedWebSocket, req: http.IncomingMessage) => {
    try {
      const url = new URL(req.url || '/ws', 'http://localhost');
      const rawToken = url.searchParams.get('token');
      if (!rawToken) {
        ws.close(4001, 'Missing token');
        return;
      }
      const payload = verifyAuthToken(rawToken);
      if (!payload) {
        ws.close(4001, 'Invalid token');
        return;
      }
      const activeUser = await verifyActiveSession(payload.userId, payload.sessionToken);
      if (!activeUser) {
        sendWs(ws, { type: 'session:invalidated', reason: 'Signed in from another device.' });
        ws.close(4001, 'Session superseded');
        return;
      }

      ws.userId = activeUser.id;
      ws.role = activeUser.role;
      ws.sessionToken = payload.sessionToken;

      let set = socketsByUser.get(activeUser.id);
      if (!set) {
        set = new Set();
        socketsByUser.set(activeUser.id, set);
      }
      set.add(ws);

      sendWs(ws, { type: 'ws:ready', userId: activeUser.id, role: activeUser.role });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
          if (msg.type === 'room:join' && typeof msg.examId === 'string') {
            ws.examId = msg.examId;
            return;
          }
          if (msg.type === 'webrtc:student_ready' && ws.role === 'student' && typeof msg.examId === 'string') {
            broadcastToRoles(
              ['teacher', 'admin'],
              {
                type: 'webrtc:student_ready',
                examId: msg.examId,
                studentId: ws.userId,
                capabilities: msg.capabilities,
              },
              msg.examId,
            );
            return;
          }
          if (msg.type === 'webrtc:signal' && typeof msg.targetUserId === 'string') {
            broadcastToUser(msg.targetUserId, {
              type: 'webrtc:signal',
              fromUserId: ws.userId,
              fromRole: ws.role,
              examId: msg.examId,
              streamKind: msg.streamKind,
              signal: msg.signal,
            });
          }
        } catch {
          // ignore malformed messages
        }
      });

      ws.on('close', () => {
        if (ws.userId) {
          const userSet = socketsByUser.get(ws.userId);
          if (userSet) {
            userSet.delete(ws);
            if (userSet.size === 0) {
              socketsByUser.delete(ws.userId);
            }
          }
        }
      });
    } catch {
      ws.close(4000, 'Connection error');
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Examination Centre listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
