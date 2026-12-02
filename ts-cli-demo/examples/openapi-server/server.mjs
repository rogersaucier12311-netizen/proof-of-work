/**
 * Tiny example API for the ts-cli-demo OpenAPI integration.
 * Zero dependencies — plain Node http only.
 *
 *   node examples/openapi-server/server.mjs
 *
 * Serves, on localhost (port from OPENAPI_EXAMPLE_PORT, default 18080):
 *   GET  /pets      — list all pets
 *   GET  /pets/:id  — get one pet (404 when missing)
 *   POST /pets      — create a pet; requires any non-empty Bearer token
 *                     (401 when missing/invalid), body { name, species? }
 *
 * The OpenAPI spec describing exactly these endpoints is openapi.yaml
 * in this directory.
 */
import http from 'node:http';

const PORT = Number(process.env.OPENAPI_EXAMPLE_PORT ?? 18080);

const pets = [
  { id: 1, name: 'Fido', species: 'dog' },
  { id: 2, name: 'Whiskers', species: 'cat' },
];
let nextId = 3;

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.trim() === '') return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Request body is not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  try {
    if (req.method === 'GET' && url.pathname === '/pets') {
      sendJson(res, 200, pets);
      return;
    }

    const idMatch = url.pathname.match(/^\/pets\/(\d+)$/);
    if (req.method === 'GET' && idMatch) {
      const pet = pets.find((p) => p.id === Number(idMatch[1]));
      if (!pet) {
        sendJson(res, 404, { error: 'Pet not found' });
        return;
      }
      sendJson(res, 200, pet);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/pets') {
      const auth = req.headers.authorization ?? '';
      if (!/^Bearer\s+\S+$/.test(auth)) {
        sendJson(res, 401, { error: 'Missing or invalid bearer token' });
        return;
      }
      const body = await readJsonBody(req);
      if (!body || typeof body.name !== 'string' || body.name.trim() === '') {
        sendJson(res, 400, { error: 'name is required' });
        return;
      }
      const pet = {
        id: nextId++,
        name: body.name,
        species: typeof body.species === 'string' ? body.species : 'unknown',
      };
      pets.push(pet);
      sendJson(res, 201, pet);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
  }
});

server.listen(PORT, () => {
  console.log(`Example OpenAPI server listening at http://localhost:${PORT}`);
});
