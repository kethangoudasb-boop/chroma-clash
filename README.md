# Chroma Clash
Real-time multiplayer color-matching card game (Classic and No Mercy), 2-10 players, bots, private 6-digit rooms.
No dependencies. Needs Node 18+ (the server test needs 22+).

## Run
    npm start          # http://localhost:3000
    npm test

Same Wi-Fi: friends open http://YOUR-COMPUTER-IP:3000.
To test two players on one computer, use a private window for the second (one browser = one account).

## Play across different networks
The server must be on a public address.
- Quick test: `cloudflared tunnel --url http://localhost:3000` and share the https link it prints.
- Hosting: put this folder on GitHub, create a Node web service (Render, Railway, Fly.io, or any Docker host).
  Start command `npm start`. The `PORT` variable is read automatically. Dockerfile included.

Run ONE instance: rooms live in memory, so a restart or a sleeping host ends all rooms.

## Behavior
- Disconnect: host passes on after 10 s; in a match a bot covers your turns after 30 s until you return;
  in the lobby your seat is freed after 60 s. Matches with nobody connected are deleted after 3 minutes.
- "Account" means the browser: there is no sign-up. Stats and history are stored per device.

## House rules chosen
- Classic Wild +4 is blocked while you hold the current color (no challenge step). No stacking.
- One round decides the winner (no points). The first card is always a number.
- No Mercy: stacking ignores color; a fresh deck is added if every card is in hands.

## Layout
    server.js      rooms, host controls, reconnect, static files
    lib/engine.js  rules and move validation
    lib/bots.js    easy / medium / hard
    lib/ws.js      WebSocket protocol
    public/        website
