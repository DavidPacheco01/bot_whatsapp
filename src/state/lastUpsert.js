export const lastUpsertState = { empty: true };

export function setLastUpsert(data) {
  lastUpsertState.empty = false;
  lastUpsertState.timestamp = Date.now();
  Object.assign(lastUpsertState, data);
}
