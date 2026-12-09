const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 1e4,
  pingInterval: 25000,
  pingTimeout: 20000,
  cors: { origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",") : "*" }
});

const PORT = Number(process.env.PORT || 3000);
const ROOM_ID = "meongle-grass-01";
const MAX_PLAYERS = 1000;
const ALLOWED_BREEDS = new Set(["maltipoo", "poodle", "maltese", "shihtzu", "bulldog", "pom", "dachshund"]);
const BAD_WORDS = ["시발", "씨발", "ㅅㅂ", "병신", "븅신", "개새끼", "새끼", "좆", "닥쳐", "미친놈", "미친년", "꺼져", "느금마", "엿먹어"];
const players = new Map();
const balls = [{x:0,y:0.53,z:5,vx:2.6,vy:3.8,vz:-1.7,radius:0.53},{x:-5,y:0.53,z:-2,vx:-2.8,vy:3.8,vz:1.8,radius:0.53},{x:6,y:0.53,z:1,vx:1.9,vy:3.8,vz:2.4,radius:0.53},{x:2,y:0.53,z:-7,vx:-1.8,vy:3.8,vz:-2.2,radius:0.53}];

app.use(express.static("public"));
app.get("/health", (_req, res) => res.json({ ok: true, players: players.size, capacity: MAX_PLAYERS }));

function cleanName(value) {
  const name = String(value || "").trim().slice(0, 8);
  if (!name || [...name].length > 8 || BAD_WORDS.some(word => name.toLowerCase().includes(word))) return null;
  return name;
}
function broadcastSnapshots() {
  const all = [...players.values()];
  for (const self of all) {
    const nearby = [];
    for (const other of all) {
      if (other.id === self.id) continue;
      const dx = other.x - self.x, dz = other.z - self.z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= 900) nearby.push({ p: other, d2 });
    }
    nearby.sort((a, b) => a.d2 - b.d2);
    const visible = [self, ...nearby.slice(0, 80).map(v => v.p)].map(p => ({
      id: p.id, name: p.name, breed: p.breed, x: p.x, z: p.z, ry: p.ry, dead: !!p.dead, age: p.age || 0
    }));
    io.to(self.id).volatile.emit("world:snapshot", {
      players: visible, count: players.size,
      balls: balls.map(b=>({x:b.x,y:b.y,z:b.z,vx:b.vx,vy:b.vy,vz:b.vz}))
    });
  }
}

io.on("connection", socket => {
  socket.on("player:join", payload => {
    if (players.has(socket.id)) return;
    if (players.size >= MAX_PLAYERS) {
      socket.emit("world:full", { message: "잔디밭이 가득 찼어요. 잠시 후 다시 입장해 주세요." });
      socket.disconnect(true);
      return;
    }
    const name = cleanName(payload && payload.name);
    const breed = ALLOWED_BREEDS.has(payload && payload.breed) ? payload.breed : "maltipoo";
    if (!name) {
      socket.emit("player:error", { message: "닉네임은 1~8글자이며 사용할 수 없는 표현은 제외해 주세요." });
      return;
    }
    const player = {
      id: socket.id, name, breed,
      dead: false,
      age: 0,
      x: (Math.random() - 0.5) * 8,
      z: (Math.random() - 0.5) * 8,
      ry: 0,
      lastMoveAt: 0
    };
    players.set(socket.id, player);
    socket.join(ROOM_ID);
    socket.emit("player:joined", { id: socket.id, capacity: MAX_PLAYERS });
    broadcastSnapshots();
  });

  socket.on("player:reborn", payload => {
    const p = players.get(socket.id);
    if (!p) {
      socket.emit("player:error", { message: "다시 입장하려면 새로고침해 주세요." });
      return;
    }
    const name = cleanName(payload && payload.name);
    if (name) p.name = name;
    p.breed = ALLOWED_BREEDS.has(payload && payload.breed) ? payload.breed : p.breed;
    p.dead = false;
    broadcastSnapshots();
  });

  socket.on("player:age", data => { const p=players.get(socket.id); if(p && Number.isInteger(data?.age)) p.age=Math.max(0,Math.min(15,data.age)); });

  socket.on("player:dead", () => {
    const p = players.get(socket.id);
    if (p) { p.dead = true; broadcastSnapshots(); }
  });

  socket.on("player:move", state => {
    const p = players.get(socket.id);
    if (!p || !state || typeof state !== "object") return;
    const now = Date.now();
    if (now - p.lastMoveAt < 65) return; // cap client updates to ~15/sec
    p.lastMoveAt = now;
    const x = Number(state.x), z = Number(state.z), ry = Number(state.ry);
    if (Number.isFinite(x)) p.x = Math.max(-19, Math.min(19, x));
    if (Number.isFinite(z)) p.z = Math.max(-19, Math.min(19, z));
    if (Number.isFinite(ry)) p.ry = Math.max(-Math.PI * 4, Math.min(Math.PI * 4, ry));
  });

  socket.on("disconnect", () => {
    if (players.delete(socket.id)) broadcastSnapshots();
  });
});

// Server-authoritative ball physics and player snapshots at 10 updates per second.
setInterval(() => {
  const dt = 0.1;
  for (const ball of balls) {
    ball.vy -= 9.8 * dt;
    ball.x += ball.vx * dt; ball.y += ball.vy * dt; ball.z += ball.vz * dt;
    if (ball.y < ball.radius) {
      ball.y = ball.radius;
      if (ball.vy < -0.7) ball.vy = -ball.vy * 0.72; else ball.vy = 0;
      ball.vx *= 0.985; ball.vz *= 0.985;
    }
    if (ball.x < -21 || ball.x > 21) { ball.x = Math.max(-21, Math.min(21, ball.x)); ball.vx *= -0.78; }
    if (ball.z < -21 || ball.z > 21) { ball.z = Math.max(-21, Math.min(21, ball.z)); ball.vz *= -0.78; }
    for (const p of players.values()) {
      const dx = ball.x - p.x, dz = ball.z - p.z, dist = Math.hypot(dx, dz);
      if (dist < 1.12) {
        const nx = dist > 0.001 ? dx / dist : 1, nz = dist > 0.001 ? dz / dist : 0;
        const speed = Math.hypot(ball.vx, ball.vz), kick = Math.max(3.1, speed * 0.55 + 2.2);
        ball.x = p.x + nx * 1.12; ball.z = p.z + nz * 1.12;
        ball.vx = nx * kick; ball.vz = nz * kick; ball.vy = Math.max(ball.vy, 3.6 + Math.min(2, speed * 0.25));
      }
    }
  }
  if (players.size) broadcastSnapshots();
}, 100);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Meongle World server listening on :${PORT} (room capacity ${MAX_PLAYERS})`);
});
