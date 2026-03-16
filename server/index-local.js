/**
 * Open Brain MCP Server — Local mode
 * Replaces Supabase + OpenRouter with PostgreSQL local + local embedding service.
 * Keeps the same MCP tool interface as the original.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import pg from "pg";
import { z } from "zod";

// --- Configuration ---

const DB_HOST = process.env.DB_HOST || "localhost";
const DB_PORT = parseInt(process.env.DB_PORT || "5433");
const DB_NAME = process.env.DB_NAME || "openbrain";
const DB_USER = process.env.DB_USER || "postgres";
const DB_PASSWORD = process.env.DB_PASSWORD || "";
const EMBEDDING_URL = process.env.EMBEDDING_URL || "http://127.0.0.1:8100";
const MCP_ACCESS_KEY = process.env.MCP_ACCESS_KEY || "";
const SERVER_PORT = parseInt(process.env.SERVER_PORT || "8200");

// --- PostgreSQL Pool ---

const pool = new pg.Pool({
  host: DB_HOST,
  port: DB_PORT,
  database: DB_NAME,
  user: DB_USER,
  password: DB_PASSWORD,
});

// --- Embedding via local service ---

async function getEmbedding(text) {
  const r = await fetch(`${EMBEDDING_URL}/v1/embeddings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input: text }),
  });
  if (!r.ok) {
    const msg = await r.text().catch(() => "");
    throw new Error(`Embedding service failed: ${r.status} ${msg}`);
  }
  const d = await r.json();
  return d.data[0].embedding;
}

// --- Metadata extraction (simple rule-based, no external LLM) ---

function extractMetadata(text) {
  const lower = text.toLowerCase();

  // Type detection
  let type = "observation";
  if (/\b(todo|tâche|task|faire|doit|should|must)\b/i.test(text)) type = "task";
  else if (/\b(idée|idea|pourquoi pas|et si|what if|maybe)\b/i.test(text)) type = "idea";
  else if (/\b(lien|link|url|http|référence|reference|voir|see)\b/i.test(text)) type = "reference";

  // Topic extraction (simple: take capitalized words that aren't sentence starters)
  const topics = [];
  const words = text.split(/\s+/);
  for (const w of words) {
    if (/^[A-ZÀ-Ü][a-zà-ü]{2,}/.test(w) && words.indexOf(w) > 0) {
      const clean = w.replace(/[.,;:!?]$/, "");
      if (!topics.includes(clean) && topics.length < 3) topics.push(clean);
    }
  }
  if (topics.length === 0) topics.push("general");

  // People detection (simple: "Prénom Nom" patterns)
  const people = [];
  const namePattern = /\b([A-ZÀ-Ü][a-zà-ü]+)\s+([A-ZÀ-Ü][a-zà-ü]+)\b/g;
  let match;
  while ((match = namePattern.exec(text)) !== null) {
    const name = `${match[1]} ${match[2]}`;
    if (!people.includes(name)) people.push(name);
  }

  // Date detection
  const dates = [];
  const datePattern = /\b(\d{4}-\d{2}-\d{2})\b/g;
  while ((match = datePattern.exec(text)) !== null) {
    dates.push(match[1]);
  }

  return { type, topics, people, action_items: [], dates_mentioned: dates, source: "mcp-local" };
}

// --- MCP Server Setup ---

const server = new McpServer({
  name: "open-brain-local",
  version: "1.0.0",
});

// Tool 1: Semantic Search
server.registerTool(
  "search_thoughts",
  {
    title: "Search Thoughts",
    description:
      "Search captured thoughts by meaning. Use when the user asks about a topic, person, or idea.",
    inputSchema: {
      query: z.string().describe("What to search for"),
      limit: z.number().optional().default(10),
      threshold: z.number().optional().default(0.5),
    },
  },
  async ({ query, limit, threshold }) => {
    try {
      const qEmb = await getEmbedding(query);
      const vectorStr = `[${qEmb.join(",")}]`;

      const { rows } = await pool.query(
        `SELECT id, content, metadata,
                (1 - (embedding <=> $1::vector)) AS similarity,
                created_at
         FROM thoughts
         WHERE 1 - (embedding <=> $1::vector) > $2
         ORDER BY embedding <=> $1::vector
         LIMIT $3`,
        [vectorStr, threshold, limit]
      );

      if (rows.length === 0) {
        return { content: [{ type: "text", text: `No thoughts found matching "${query}".` }] };
      }

      const results = rows.map((t, i) => {
        const m = t.metadata || {};
        const parts = [
          `--- Result ${i + 1} (${(t.similarity * 100).toFixed(1)}% match) ---`,
          `Captured: ${new Date(t.created_at).toLocaleDateString()}`,
          `Type: ${m.type || "unknown"}`,
        ];
        if (Array.isArray(m.topics) && m.topics.length) parts.push(`Topics: ${m.topics.join(", ")}`);
        if (Array.isArray(m.people) && m.people.length) parts.push(`People: ${m.people.join(", ")}`);
        parts.push(`\n${t.content}`);
        return parts.join("\n");
      });

      return { content: [{ type: "text", text: `Found ${rows.length} thought(s):\n\n${results.join("\n\n")}` }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    }
  }
);

// Tool 2: List Recent
server.registerTool(
  "list_thoughts",
  {
    title: "List Recent Thoughts",
    description: "List recently captured thoughts with optional filters.",
    inputSchema: {
      limit: z.number().optional().default(10),
      type: z.string().optional().describe("Filter by type: observation, task, idea, reference"),
      topic: z.string().optional().describe("Filter by topic tag"),
      days: z.number().optional().describe("Only thoughts from the last N days"),
    },
  },
  async ({ limit, type, topic, days }) => {
    try {
      let query = `SELECT content, metadata, created_at FROM thoughts`;
      const conditions = [];
      const params = [];
      let idx = 1;

      if (type) {
        conditions.push(`metadata->>'type' = $${idx++}`);
        params.push(type);
      }
      if (topic) {
        conditions.push(`metadata->'topics' ? $${idx++}`);
        params.push(topic);
      }
      if (days) {
        conditions.push(`created_at > now() - interval '${parseInt(days)} days'`);
      }

      if (conditions.length > 0) query += ` WHERE ` + conditions.join(" AND ");
      query += ` ORDER BY created_at DESC LIMIT $${idx}`;
      params.push(limit);

      const { rows } = await pool.query(query, params);

      if (rows.length === 0) {
        return { content: [{ type: "text", text: "No thoughts found." }] };
      }

      const results = rows.map((t, i) => {
        const m = t.metadata || {};
        const tags = Array.isArray(m.topics) ? m.topics.join(", ") : "";
        return `${i + 1}. [${new Date(t.created_at).toLocaleDateString()}] (${m.type || "??"}${tags ? " - " + tags : ""})\n   ${t.content}`;
      });

      return { content: [{ type: "text", text: `${rows.length} recent thought(s):\n\n${results.join("\n\n")}` }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    }
  }
);

// Tool 3: Stats
server.registerTool(
  "thought_stats",
  {
    title: "Thought Statistics",
    description: "Get a summary of all captured thoughts.",
    inputSchema: {},
  },
  async () => {
    try {
      const { rows: [{ count }] } = await pool.query(`SELECT count(*)::int FROM thoughts`);
      const { rows } = await pool.query(`SELECT metadata, created_at FROM thoughts ORDER BY created_at DESC`);

      const types = {};
      const topics = {};
      const people = {};

      for (const r of rows) {
        const m = r.metadata || {};
        if (m.type) types[m.type] = (types[m.type] || 0) + 1;
        if (Array.isArray(m.topics)) for (const t of m.topics) topics[t] = (topics[t] || 0) + 1;
        if (Array.isArray(m.people)) for (const p of m.people) people[p] = (people[p] || 0) + 1;
      }

      const sort = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 10);

      const lines = [
        `Total thoughts: ${count}`,
        `Date range: ${rows.length ? new Date(rows[rows.length - 1].created_at).toLocaleDateString() + " → " + new Date(rows[0].created_at).toLocaleDateString() : "N/A"}`,
        "",
        "Types:",
        ...sort(types).map(([k, v]) => `  ${k}: ${v}`),
      ];

      if (Object.keys(topics).length) {
        lines.push("", "Top topics:");
        for (const [k, v] of sort(topics)) lines.push(`  ${k}: ${v}`);
      }

      if (Object.keys(people).length) {
        lines.push("", "People mentioned:");
        for (const [k, v] of sort(people)) lines.push(`  ${k}: ${v}`);
      }

      return { content: [{ type: "text", text: lines.join("\n") }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    }
  }
);

// Tool 4: Capture Thought
server.registerTool(
  "capture_thought",
  {
    title: "Capture Thought",
    description:
      "Save a new thought to Open Brain. Generates an embedding and extracts metadata automatically.",
    inputSchema: {
      content: z.string().describe("The thought to capture"),
    },
  },
  async ({ content }) => {
    try {
      const [embedding, metadata] = await Promise.all([
        getEmbedding(content),
        Promise.resolve(extractMetadata(content)),
      ]);

      const vectorStr = `[${embedding.join(",")}]`;

      await pool.query(
        `INSERT INTO thoughts (content, embedding, metadata) VALUES ($1, $2::vector, $3)`,
        [content, vectorStr, JSON.stringify(metadata)]
      );

      let confirmation = `Captured as ${metadata.type || "thought"}`;
      if (metadata.topics.length) confirmation += ` — ${metadata.topics.join(", ")}`;
      if (metadata.people.length) confirmation += ` | People: ${metadata.people.join(", ")}`;

      return { content: [{ type: "text", text: confirmation }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
    }
  }
);

// --- Hono HTTP Server ---

const app = new Hono();

app.all("/mcp/*", async (c) => {
  if (MCP_ACCESS_KEY) {
    const provided = c.req.header("x-brain-key") || new URL(c.req.url).searchParams.get("key");
    if (!provided || provided !== MCP_ACCESS_KEY) {
      return c.json({ error: "Invalid or missing access key" }, 401);
    }
  }

  // Simple SSE-based MCP transport for Node.js
  // For now, handle as JSON-RPC over HTTP POST
  if (c.req.method === "POST") {
    const body = await c.req.json();
    // Route through MCP server
    const response = await handleMcpRequest(body);
    return c.json(response);
  }

  return c.json({ name: "open-brain-local", version: "1.0.0", status: "ok" });
});

app.get("/health", (c) => {
  return c.json({ status: "ok", name: "open-brain-local" });
});

// --- Simple JSON-RPC handler for MCP ---

async function handleMcpRequest(request) {
  const { method, params, id } = request;

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "open-brain-local", version: "1.0.0" },
      },
    };
  }

  if (method === "tools/list") {
    const tools = [
      {
        name: "search_thoughts",
        description: "Search captured thoughts by meaning.",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "What to search for" },
            limit: { type: "number", description: "Max results", default: 10 },
            threshold: { type: "number", description: "Similarity threshold", default: 0.5 },
          },
          required: ["query"],
        },
      },
      {
        name: "list_thoughts",
        description: "List recently captured thoughts with optional filters.",
        inputSchema: {
          type: "object",
          properties: {
            limit: { type: "number", default: 10 },
            type: { type: "string", description: "Filter by type" },
            topic: { type: "string", description: "Filter by topic" },
            days: { type: "number", description: "Last N days" },
          },
        },
      },
      {
        name: "thought_stats",
        description: "Get summary statistics of captured thoughts.",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "capture_thought",
        description: "Save a new thought with automatic embedding and metadata.",
        inputSchema: {
          type: "object",
          properties: {
            content: { type: "string", description: "The thought to capture" },
          },
          required: ["content"],
        },
      },
    ];
    return { jsonrpc: "2.0", id, result: { tools } };
  }

  if (method === "tools/call") {
    const { name, arguments: args } = params;
    try {
      // Find and call the registered tool handler
      const handlers = {
        search_thoughts: async (a) => {
          const qEmb = await getEmbedding(a.query);
          const vectorStr = `[${qEmb.join(",")}]`;
          const limit = a.limit || 10;
          const threshold = a.threshold || 0.5;

          const { rows } = await pool.query(
            `SELECT id, content, metadata,
                    (1 - (embedding <=> $1::vector)) AS similarity,
                    created_at
             FROM thoughts
             WHERE 1 - (embedding <=> $1::vector) > $2
             ORDER BY embedding <=> $1::vector
             LIMIT $3`,
            [vectorStr, threshold, limit]
          );

          if (rows.length === 0) {
            return { content: [{ type: "text", text: `No thoughts found matching "${a.query}".` }] };
          }

          const results = rows.map((t, i) => {
            const m = t.metadata || {};
            const parts = [
              `--- Result ${i + 1} (${(Number(t.similarity) * 100).toFixed(1)}% match) ---`,
              `Captured: ${new Date(t.created_at).toLocaleDateString()}`,
              `Type: ${m.type || "unknown"}`,
            ];
            if (Array.isArray(m.topics) && m.topics.length) parts.push(`Topics: ${m.topics.join(", ")}`);
            if (Array.isArray(m.people) && m.people.length) parts.push(`People: ${m.people.join(", ")}`);
            parts.push(`\n${t.content}`);
            return parts.join("\n");
          });

          return { content: [{ type: "text", text: `Found ${rows.length} thought(s):\n\n${results.join("\n\n")}` }] };
        },

        list_thoughts: async (a) => {
          const limit = a.limit || 10;
          let query = `SELECT content, metadata, created_at FROM thoughts`;
          const conditions = [];
          const params = [];
          let idx = 1;

          if (a.type) { conditions.push(`metadata->>'type' = $${idx++}`); params.push(a.type); }
          if (a.topic) { conditions.push(`metadata->'topics' ? $${idx++}`); params.push(a.topic); }
          if (a.days) { conditions.push(`created_at > now() - interval '${parseInt(a.days)} days'`); }

          if (conditions.length > 0) query += ` WHERE ` + conditions.join(" AND ");
          query += ` ORDER BY created_at DESC LIMIT $${idx}`;
          params.push(limit);

          const { rows } = await pool.query(query, params);

          if (rows.length === 0) {
            return { content: [{ type: "text", text: "No thoughts found." }] };
          }

          const results = rows.map((t, i) => {
            const m = t.metadata || {};
            const tags = Array.isArray(m.topics) ? m.topics.join(", ") : "";
            return `${i + 1}. [${new Date(t.created_at).toLocaleDateString()}] (${m.type || "??"}${tags ? " - " + tags : ""})\n   ${t.content}`;
          });

          return { content: [{ type: "text", text: `${rows.length} recent thought(s):\n\n${results.join("\n\n")}` }] };
        },

        thought_stats: async () => {
          const { rows: [{ count }] } = await pool.query(`SELECT count(*)::int FROM thoughts`);
          const { rows } = await pool.query(`SELECT metadata, created_at FROM thoughts ORDER BY created_at DESC`);

          const types = {}, topics = {}, people = {};
          for (const r of rows) {
            const m = r.metadata || {};
            if (m.type) types[m.type] = (types[m.type] || 0) + 1;
            if (Array.isArray(m.topics)) for (const t of m.topics) topics[t] = (topics[t] || 0) + 1;
            if (Array.isArray(m.people)) for (const p of m.people) people[p] = (people[p] || 0) + 1;
          }

          const sort = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 10);
          const lines = [
            `Total thoughts: ${count}`,
            `Date range: ${rows.length ? new Date(rows[rows.length - 1].created_at).toLocaleDateString() + " → " + new Date(rows[0].created_at).toLocaleDateString() : "N/A"}`,
            "", "Types:", ...sort(types).map(([k, v]) => `  ${k}: ${v}`),
          ];
          if (Object.keys(topics).length) { lines.push("", "Top topics:"); for (const [k, v] of sort(topics)) lines.push(`  ${k}: ${v}`); }
          if (Object.keys(people).length) { lines.push("", "People mentioned:"); for (const [k, v] of sort(people)) lines.push(`  ${k}: ${v}`); }

          return { content: [{ type: "text", text: lines.join("\n") }] };
        },

        capture_thought: async (a) => {
          const [embedding, metadata] = await Promise.all([
            getEmbedding(a.content),
            Promise.resolve(extractMetadata(a.content)),
          ]);

          const vectorStr = `[${embedding.join(",")}]`;
          await pool.query(
            `INSERT INTO thoughts (content, embedding, metadata) VALUES ($1, $2::vector, $3)`,
            [a.content, vectorStr, JSON.stringify(metadata)]
          );

          let confirmation = `Captured as ${metadata.type || "thought"}`;
          if (metadata.topics.length) confirmation += ` — ${metadata.topics.join(", ")}`;
          if (metadata.people.length) confirmation += ` | People: ${metadata.people.join(", ")}`;
          return { content: [{ type: "text", text: confirmation }] };
        },
      };

      const handler = handlers[name];
      if (!handler) {
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true } };
      }

      const result = await handler(args || {});
      return { jsonrpc: "2.0", id, result };
    } catch (err) {
      return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true } };
    }
  }

  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
}

// --- Start ---

serve({ fetch: app.fetch, port: SERVER_PORT }, () => {
  console.log(`Open Brain Local MCP server running on http://127.0.0.1:${SERVER_PORT}`);
  console.log(`  DB: ${DB_HOST}:${DB_PORT}/${DB_NAME}`);
  console.log(`  Embeddings: ${EMBEDDING_URL}`);
  console.log(`  Auth: ${MCP_ACCESS_KEY ? "enabled" : "disabled (no MCP_ACCESS_KEY set)"}`);
});
