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
const MAX_PLAYERS = 100;
let WORLD_START_AT = Date.now(); // Reset whenever the park becomes empty.
const ALLOWED_BREEDS = new Set(["maltipoo", "poodle", "maltese", "shihtzu", "bulldog", "pom", "dachshund"]);
const BAD_WORDS = ["시발", "씨발", "ㅅㅂ", "병신", "븅신", "개새끼", "새끼", "좆", "닥쳐", "미친놈", "미친년", "꺼져", "느금마", "엿먹어"];
const players = new Map();
const MEAT_COUNT = 27;
const meats = [];
function meatSpotFree(x,z,ignore=-1){
  if(Math.hypot(x,z)<2.0) return false;
  if([[0,-16],[16,0],[0,16],[-16,0]].some(([bx,bz])=>Math.hypot(x-bx,z-bz)<2.4)) return false;
  return meats.every((m,i)=>i===ignore||Math.hypot(x-m.x,z-m.z)>=2.0);
}
function randomMeatSpot(ignore=-1){
  for(let n=0;n<3000;n++){
    const x=(Math.random()-.5)*34,z=(Math.random()-.5)*34;
    if(meatSpotFree(x,z,ignore)) return {x,z};
  }
  return {x:0,z:0};
}
for(let i=0;i<MEAT_COUNT;i++){const p=randomMeatSpot();meats.push({x:p.x,z:p.z,ry:Math.random()*Math.PI*2,visible:true})}
function sendMeatState(to=io){to.emit('meat:state',meats.map(m=>({...m})))}

const poops = new Map();
let nextPoopId = 1;
const BALL_STARTS = [
  {x:0,y:0.53,z:5,vx:2.6,vy:0,vz:-1.7,radius:0.53},
  {x:-5,y:0.53,z:-2,vx:-2.8,vy:0,vz:1.8,radius:0.53},
  {x:6,y:0.53,z:1,vx:1.9,vy:0,vz:2.4,radius:0.53},
  {x:2,y:0.53,z:-7,vx:-1.8,vy:0,vz:-2.2,radius:0.53},
  {x:-10,y:0.53,z:4,vx:2.1,vy:0,vz:1.6,radius:0.53},
  {x:10,y:0.53,z:-4,vx:-2.2,vy:0,vz:-1.5,radius:0.53}
];
const balls = BALL_STARTS.map(b => ({...b}));
function resetParkWhenEmpty() {
  if (players.size !== 0) return;
  poops.clear();
  for (let i = 0; i < balls.length; i++) {
    for (const key of Object.keys(balls[i])) delete balls[i][key];
    Object.assign(balls[i], BALL_STARTS[i]);
  }
  WORLD_START_AT = Date.now();
}

app.use(express.static("public"));
app.get("/health", (_req, res) => res.json({ ok: true, players: players.size, capacity: MAX_PLAYERS }));

function cleanName(value) {
  const name = String(value || "").trim().slice(0, 8);
  if (!name || [...name].length > 8 || BAD_WORDS.some(word => name.toLowerCase().includes(word))) return null;
  return name;
}
function broadcastSnapshots() {
  const visible = [...players.values()].map(p => ({
    id: p.id, name: p.name, breed: p.breed,
    x: p.x, y: p.y || 0, z: p.z, ry: p.ry,
    dead: !!p.dead, age: p.age || 0,
    jumping: Date.now() < (p.jumpUntil || 0), jumpStartedAt: p.jumpStartedAt || 0
  }));
  // The park counter shows living dogs only. Dead players remain in the world
  // as skeletons, but are removed from the "together" count immediately.
  const livingCount = visible.reduce((total, p) => total + (p.dead ? 0 : 1), 0);
  for (const self of players.values()) {
    io.to(self.id).emit("world:snapshot", {
      players: visible,
      count: livingCount,
      dayPhase: ((Date.now() - WORLD_START_AT) / 1000) % 160,
      balls: balls.map(b => ({x:b.x,y:b.y,z:b.z,vx:b.vx,vy:b.vy,vz:b.vz}))
    });
  }
}

io.on("connection", socket => {
  socket.on("player:join", payload => {
    if (players.has(socket.id)) {
      socket.emit("player:joined", { id: socket.id, capacity: MAX_PLAYERS });
      broadcastSnapshots();
      return;
    }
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
      y: 0,
      jumpUntil: 0,
      jumpStartedAt: 0,
      lastMoveAt: 0
    };
    players.set(socket.id, player);
    socket.join(ROOM_ID);
    socket.emit("poop:state", [...poops.values()]);
    sendMeatState(socket);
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
    p.age = 0;
    broadcastSnapshots();
  });

  socket.on("player:age", data => { const p=players.get(socket.id); if(p && Number.isInteger(data?.age)) p.age=Math.max(0,Math.min(15,data.age)); });

  socket.on("player:dead", () => {
    const p = players.get(socket.id);
    if (p) { p.dead = true; broadcastSnapshots(); }
  });

  socket.on("poop:create", data => {
    const p = players.get(socket.id);
    if (!p || !data || !Number.isFinite(Number(data.x)) || !Number.isFinite(Number(data.z))) return;
    const x = Math.max(-21, Math.min(21, Number(data.x)));
    const z = Math.max(-21, Math.min(21, Number(data.z)));
    const id = String(nextPoopId++);
    poops.set(id, { id, x, z });
    if (poops.size >= 100) {
      poops.clear();
      io.to(ROOM_ID).emit("poop:cleaned");
    } else {
      io.to(ROOM_ID).emit("poop:add", { id, x, z });
    }
  });

  socket.on("poop:remove", data => {
    const p = players.get(socket.id);
    const id = String(data && data.id || "");
    if (!p || !id || !poops.has(id)) return;
    poops.delete(id);
    io.to(ROOM_ID).emit("poop:remove", { id });
  });



  socket.on("ball:kick", data => {
    const p = players.get(socket.id);
    const index = Number(data && data.index);
    if (!p || p.dead || !Number.isInteger(index) || index < 0 || index >= balls.length) return;
    const ball = balls[index];
    const dx = ball.x - p.x, dz = ball.z - p.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 2.35) return;
    const nx = dist > 0.05 ? dx / dist : -Math.sin(p.ry || 0);
    const nz = dist > 0.05 ? dz / dist : -Math.cos(p.ry || 0);
    ball.x = p.x + nx * 1.18;
    ball.z = p.z + nz * 1.18;
    ball.vx = nx * 8.5;
    ball.vz = nz * 8.5;
    ball.vy = Math.max(ball.vy, 2.8);
    io.to(ROOM_ID).emit("ball:kicked", { index, by: p.id });
    broadcastSnapshots();
  });

  socket.on("meat:eat", data => {
    const p=players.get(socket.id);
    const index=Number(data&&data.index);
    if(!p||p.dead||!Number.isInteger(index)||index<0||index>=meats.length)return;
    const meat=meats[index];
    if(!meat.visible||Math.hypot(p.x-meat.x,p.z-meat.z)>2.35)return;
    const next=randomMeatSpot(index);
    meat.x=next.x;meat.z=next.z;meat.ry=Math.random()*Math.PI*2;meat.visible=true;
    io.to(ROOM_ID).emit("meat:collected",{index,by:p.id,x:meat.x,z:meat.z,ry:meat.ry});
  });

  socket.on("player:train", data => {
    const attacker = players.get(socket.id);
    const targetId = String(data && data.targetId || "");
    const target = players.get(targetId);
    const now = Date.now();
    if (!attacker || attacker.dead || attacker.age < 7 || !target || target.id === attacker.id || target.dead) return;
    if (now < (attacker.trainCooldownUntil || 0)) return;
    const dx = target.x - attacker.x, dz = target.z - attacker.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.8 || dist > 3.6) return;
    const fx = -Math.sin(attacker.ry || 0), fz = -Math.cos(attacker.ry || 0);
    const facing = (dx * fx + dz * fz) / dist;
    if (facing < -0.25) return; // 넓은 시야각: 상대와 정면으로 마주볼 필요 없음
    const from = { x: target.x, z: target.z };
    const nx = dx / dist, nz = dz / dist;
    const to = { x: Math.max(-19, Math.min(19, target.x + nx * 4.4)), z: Math.max(-19, Math.min(19, target.z + nz * 4.4)) };
    attacker.trainCooldownUntil = now + 33000;
    target.x = to.x; target.z = to.z; target.ry = Math.atan2(-nx, -nz);
    io.to(ROOM_ID).emit("player:trained", { attackerId: attacker.id, targetId: target.id, from, to, startedAt: now });
    broadcastSnapshots();
  });

  socket.on("player:greet", data => {
    const p = players.get(socket.id);
    const message = String(data && data.message || "");
    if (!p || p.dead || !["사랑해", "화났어", "우울해"].includes(message)) return;
    io.to(ROOM_ID).emit("player:greet", { id: socket.id, message });
  });

  socket.on("player:jump", () => {
    const p = players.get(socket.id);
    if (!p || p.dead) return;
    p.jumpStartedAt = Date.now();
    p.jumpUntil = p.jumpStartedAt + 700;
  });

  socket.on("player:move", state => {
    const p = players.get(socket.id);
    if (!p || !state || typeof state !== "object") return;
    const now = Date.now();
    if (now - p.lastMoveAt < 65) return; // cap client updates to ~15/sec
    p.lastMoveAt = now;
    const x = Number(state.x), y = Number(state.y), z = Number(state.z), ry = Number(state.ry);
    if (Number.isFinite(x)) p.x = Math.max(-19, Math.min(19, x));
    if (Number.isFinite(y)) p.y = Math.max(0, Math.min(3, y));
    if (Number.isFinite(z)) p.z = Math.max(-19, Math.min(19, z));
    if (Number.isFinite(ry)) p.ry = Math.max(-Math.PI * 4, Math.min(Math.PI * 4, ry));
  });

  socket.on("disconnect", () => {
    if (players.delete(socket.id)) {
      resetParkWhenEmpty();
      broadcastSnapshots();
    }
  });
});

// Server-authoritative ball physics and player snapshots at 10 updates per second.
setInterval(() => {
  const dt = 0.05;
  for (const ball of balls) {
    if (!ball.lastHitBy) ball.lastHitBy = new Map();
    ball.vy -= 9.8 * dt;
    ball.x += ball.vx * dt; ball.y += ball.vy * dt; ball.z += ball.vz * dt;
    if (ball.y <= ball.radius) {
      ball.y = ball.radius;
      if (ball.vy < -0.35) ball.vy = -ball.vy * 0.78;
      else ball.vy = 0;
      ball.vx *= 0.997; ball.vz *= 0.997;
      if (Math.abs(ball.vx) < 0.025) ball.vx = 0;
      if (Math.abs(ball.vz) < 0.025) ball.vz = 0;
    }
    if (ball.x < -21 || ball.x > 21) { ball.x = Math.max(-21, Math.min(21, ball.x)); ball.vx *= -0.78; }
    if (ball.z < -21 || ball.z > 21) { ball.z = Math.max(-21, Math.min(21, ball.z)); ball.vz *= -0.78; }
    for (const p of players.values()) {
      if (p.dead) continue;
      const dx = ball.x - p.x, dz = ball.z - p.z;
      const dogBaseY = Number.isFinite(p.y) ? p.y : 0;
      const ballBottom = ball.y - ball.radius;
      const ballTop = ball.y + ball.radius;
      // A dog's body occupies a vertical capsule from its feet to its back.
      const bodyBottom = dogBaseY + 0.08;
      const bodyTop = dogBaseY + 1.28;
      if (ballTop <= bodyBottom || ballBottom >= bodyTop) continue;

      const dist = Math.hypot(dx, dz);
      const minDist = 1.24;
      if (dist < minDist) {
        const nx = dist > 0.001 ? dx / dist : (p.ry ? -Math.sin(p.ry) : 1);
        const nz = dist > 0.001 ? dz / dist : (p.ry ? -Math.cos(p.ry) : 0);
        const speed = Math.hypot(ball.vx, ball.vz);
        const bounce = Math.max(7.4, speed * 0.92 + 4.2);
        // Move the ball fully outside the dog so their meshes cannot overlap.
        ball.x = p.x + nx * minDist;
        ball.z = p.z + nz * minDist;
        ball.vx = nx * bounce;
        ball.vz = nz * bounce;
        ball.vy = Math.max(ball.vy, 3.0 + Math.min(1.8, speed * 0.18));
        const lastHit = ball.lastHitBy.get(p.id) || 0;
        if (Date.now() - lastHit > 850) {
          ball.lastHitBy.set(p.id, Date.now());
          io.to(p.id).emit("ball:hit", { index: balls.indexOf(ball) });
          if (!ball.lastImpactBroadcastAt || Date.now() - ball.lastImpactBroadcastAt > 300) {
            ball.lastImpactBroadcastAt = Date.now();
            io.to(ROOM_ID).emit("ball:impact", { index: balls.indexOf(ball) });
          }
        }
      }
    }
  }
  if (players.size) broadcastSnapshots();
}, 50);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Meongle World server listening on :${PORT} (room capacity ${MAX_PLAYERS})`);
});
