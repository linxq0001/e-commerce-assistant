import "server-only";

export function selectionServiceConnection() {
  return {
    baseUrl: (process.env.SELECTION_SERVICE_URL ?? "http://127.0.0.1:4103").replace(/\/$/, ""),
    token: process.env.SELECTION_SERVICE_TOKEN ?? "",
  };
}

export async function selectionServiceFetch(path: string, init?: RequestInit) {
  const connection = selectionServiceConnection();
  return fetch(`${connection.baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${connection.token}`,
      ...init?.headers,
    },
    cache: "no-store",
  });
}
