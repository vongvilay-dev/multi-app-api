const ALLOWED_APPS = new Set(["store", "learning", "dorm", "radio", "tv"]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Admin-Token",
    };

    // ຮອງຮັບ Preflight request (CORS)
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    try {
      // 1. ດຶງຂໍ້ມູນທັງໝົດຂອງແອັບ: GET /api/items?app=store
      if (url.pathname === "/api/items" && request.method === "GET") {
        const app = normalizeApp(url.searchParams.get("app"));
        if (!ALLOWED_APPS.has(app)) {
          return jsonError("Invalid or unsupported app", 400, corsHeaders);
        }

        const items = await getAppItems(env, app);
        return Response.json(
          { app, count: items.length, items },
          {
            headers: {
              ...corsHeaders,
              "Cache-Control": "no-store",
            },
          }
        );
      }

      // ກວດສອບສິດ Admin ສຳລັບການເພີ່ມ / ແກ້ໄຂ / ລົບ
      if (url.pathname.startsWith("/api/")) {
        if (!isAuthorizedAdmin(request, env)) {
          return jsonError("Unauthorized: Admin token required", 401, corsHeaders);
        }

        // 2. ເພີ່ມຂໍ້ມູນໃໝ່: POST /api/items?app=store (ຫຼື body.app)
        if (url.pathname === "/api/items" && request.method === "POST") {
          const body = await parseJsonBody(request);
          if (!body) {
            return jsonError("Invalid JSON body", 400, corsHeaders);
          }

          const queryApp = url.searchParams.get("app");
          const app = normalizeApp(body.app ?? queryApp);
          if (!ALLOWED_APPS.has(app)) {
            return jsonError("Invalid or unsupported app", 400, corsHeaders);
          }

          const title = String(body.title ?? "").trim();
          const detail = String(body.detail ?? "").trim();
          const genre = body.genre !== undefined ? String(body.genre).trim() : "";

          if (!title) {
            return jsonError("Title is required", 400, corsHeaders);
          }

          const now = new Date().toISOString();
          const newItem = {
            id: crypto.randomUUID(),
            app,
            title,
            detail,
            ...(genre ? { genre } : {}),
            createdAt: now,
            updatedAt: now,
          };

          const items = await getAppItems(env, app);
          items.unshift(newItem);
          await saveAppItems(env, app, items);

          return Response.json(
            { message: "Created", item: newItem },
            { status: 201, headers: corsHeaders }
          );
        }

        // 3. ແກ້ໄຂ ຫຼື ລົບ ຕາມ ID: PUT / DELETE /api/items/:id?app=store
        const itemRouteMatch = url.pathname.match(/^\/api\/items\/([^/]+)$/);
        if (itemRouteMatch) {
          const id = decodeURIComponent(itemRouteMatch[1]).trim();
          const queryApp = normalizeApp(url.searchParams.get("app"));

          // ແກ້ໄຂຂໍ້ມູນ: PUT /api/items/:id?app=store
          if (request.method === "PUT") {
            const body = await parseJsonBody(request);
            if (!body) {
              return jsonError("Invalid JSON body", 400, corsHeaders);
            }

            const app = normalizeApp(body.app ?? queryApp);
            if (!ALLOWED_APPS.has(app)) {
              return jsonError("Invalid or unsupported app", 400, corsHeaders);
            }

            const items = await getAppItems(env, app);
            const index = items.findIndex((item) => item.id === id);
            if (index === -1) {
              return jsonError("Item not found", 404, corsHeaders);
            }

            const current = items[index];
            const nextTitle =
              body.title !== undefined ? String(body.title).trim() : current.title;
            const nextDetail =
              body.detail !== undefined ? String(body.detail).trim() : current.detail;
            const nextGenre =
              body.genre !== undefined ? String(body.genre).trim() : current.genre;

            if (!nextTitle) {
              return jsonError("Title cannot be empty", 400, corsHeaders);
            }

            const updatedItem = {
              ...current,
              title: nextTitle,
              detail: nextDetail,
              ...(nextGenre ? { genre: nextGenre } : {}),
              updatedAt: new Date().toISOString(),
            };

            items[index] = updatedItem;
            await saveAppItems(env, app, items);

            return Response.json(
              { message: "Updated", item: updatedItem },
              { headers: corsHeaders }
            );
          }

          // ລົບຂໍ້ມູນ: DELETE /api/items/:id?app=store
          if (request.method === "DELETE") {
            const app = queryApp;
            if (!ALLOWED_APPS.has(app)) {
              return jsonError("Invalid or unsupported app", 400, corsHeaders);
            }

            const items = await getAppItems(env, app);
            const filtered = items.filter((item) => item.id !== id);
            if (filtered.length === items.length) {
              return jsonError("Item not found", 404, corsHeaders);
            }

            await saveAppItems(env, app, filtered);

            return Response.json(
              { message: "Deleted", id, app },
              { headers: corsHeaders }
            );
          }
        }

        return jsonError("Endpoint not found", 404, corsHeaders);
      }

      // 4. ເສิร์ฟไฟล์ Static (index.html, From Home to Da Nang.html, sitemap.xml, robots.txt) ຜ່ານ env.ASSETS
      if (env.ASSETS) {
        const assetResponse = await env.ASSETS.fetch(request);
        if (assetResponse && assetResponse.status !== 404) {
          const headers = new Headers(assetResponse.headers);
          const pathname = decodeURIComponent(url.pathname).toLowerCase();

          if (pathname.endsWith(".xml")) {
            headers.set("Content-Type", "application/xml; charset=utf-8");
          } else if (pathname.endsWith(".txt")) {
            headers.set("Content-Type", "text/plain; charset=utf-8");
          } else if (pathname.endsWith(".html") || pathname.endsWith("/")) {
            headers.set("Content-Type", "text/html; charset=utf-8");
          }

          return new Response(assetResponse.body, {
            status: assetResponse.status,
            statusText: assetResponse.statusText,
            headers,
          });
        }
      }

      return jsonError("Endpoint not found", 404, corsHeaders);
    } catch (err) {
      return jsonError(err?.message || "Internal Server Error", 500, corsHeaders);
    }
  },
};

function normalizeApp(value) {
  return String(value ?? "").trim().toLowerCase();
}

function isAuthorizedAdmin(request, env) {
  const authHeader = request.headers.get("Authorization") || "";
  if (!env.ADMIN_TOKEN) return false;
  return authHeader === `Bearer ${env.ADMIN_TOKEN}`;
}

async function parseJsonBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function storageKey(app) {
  return `app_items:${app}`;
}

async function getAppItems(env, app) {
  const raw = await env.APPS_KV.get(storageKey(app));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveAppItems(env, app, items) {
  await env.APPS_KV.put(storageKey(app), JSON.stringify(items));
}

function jsonError(message, status, headers) {
  return Response.json({ error: message }, { status, headers });
}
