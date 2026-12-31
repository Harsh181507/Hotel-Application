// Live updates over WebSockets (Socket.IO).
//
// Sending messages goes through the REST API (POST .../messages) so it gets
// validation, rate limiting and a saved copy. The socket only PUSHES events:
//   message:new, messages:read, request:new, request:updated, request:escalated,
//   order:new, order:updated, order:changed (staff: edited or cancelled before the kitchen accepted it), order:escalated, room:updated,
//   hk:alert (rings a housekeeper or manager), hk:changed (Auto/Manual, or who is on duty),
//   stay:updated, session:ended, typing
// Department staff (housekeeping/kitchen/maintenance) only join their
// department's channel, so they never receive guest chats.
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'redis';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { authenticate } from '../lib/tokens.js';
import { deptChannel, hotelChannel, memberChannel, setIo, staffChannel, stayChannel } from '../lib/realtime.js';
import { countRequest } from '../lib/usage.js';
import { departmentOf, HK_MANAGER } from '../lib/departments.js';

export async function attachSocket(httpServer) {
  const io = new Server(httpServer, {
    cors: { origin: config.allowedOrigins, credentials: true },
  });

  // With several server instances, Redis relays events between them.
  if (config.redisUrl) {
    const pub = createClient({ url: config.redisUrl });
    const sub = pub.duplicate();
    await Promise.all([pub.connect(), sub.connect()]);
    io.adapter(createAdapter(pub, sub));
    console.log('Socket.IO using Redis adapter');
  }

  // Client connects with:  io(URL, { auth: { token } })
  io.use(async (socket, next) => {
    try {
      socket.data.user = await authenticate(socket.handshake.auth?.token);
      countRequest(socket.data.user.hotelId);
      next();
    } catch (err) {
      next(new Error(err.message || 'Unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user;
    socket.join(hotelChannel(user.hotelId));
    if (user.type !== 'guest') socket.join(memberChannel(user.hotelId, user.id));

    if (user.type === 'guest') {
      socket.join(stayChannel(user.stayId));
      socket.on('typing', () => {
        socket.to(staffChannel(user.hotelId)).emit('typing', { stayId: user.stayId, from: 'guest' });
      });
    } else if (departmentOf(user)) {
      socket.join(deptChannel(user.hotelId, departmentOf(user)));
      if (user.role === HK_MANAGER) socket.join(deptChannel(user.hotelId, HK_MANAGER));
    } else {
      socket.join(staffChannel(user.hotelId));
      socket.on('typing', async ({ stayId } = {}) => {
        const { rows: [ok] } = await query(
          'SELECT 1 FROM stays WHERE id = $1 AND hotel_id = $2 AND active',
          [Number(stayId) || 0, user.hotelId],
        ).catch(() => ({ rows: [] }));
        if (ok) socket.to(stayChannel(stayId)).emit('typing', { stayId, from: 'staff' });
      });
    }
  });

  setIo(io);
  return io;
}
