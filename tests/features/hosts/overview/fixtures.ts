import type { Host, SshSession } from "@/lib/api/types";

export function host(id: string): Host {
  return {
    id,
    name: `Server ${id}`,
    host: `${id}.example.invalid`,
    port: 22,
    username: "ops",
    groupId: null,
    authMethod: "key",
    keyPath: null,
    favorite: false,
    color: null,
    tags: [id === "b" ? "prod" : "lab"],
    note: null,
    sortOrder: 0,
    lastUsedAt: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

export function session(hostId: string, id = hostId): SshSession {
  return {
    id,
    hostId,
    title: hostId,
    address: `ops@${hostId}.example.invalid:22`,
    cols: 120,
    rows: 32,
    connectedAt: 10,
  };
}
