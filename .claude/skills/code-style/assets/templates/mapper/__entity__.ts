import { __Entities__Service } from './__Entities__';

type Status = __Entities__Service.__Entity__Status;

// Replace with the generated/DTO type for one wire row.
type Wire__Entity__ = {
  id: string;
  display_name: string;
  status: string;
  created_at: { seconds: number };
};

export function to__Entity__Status(status: string): Status {
  switch (status) {
    case 'ACTIVE':
      return 'active';
    case 'ARCHIVED':
      return 'archived';
    default:
      // values added server-side before this app knows them degrade safely
      return 'unknown';
  }
}

export function toWire__Entity__Status(status: Status): string {
  switch (status) {
    case 'active':
      return 'ACTIVE';
    case 'archived':
      return 'ARCHIVED';
    default:
      return 'UNKNOWN';
  }
}

export function to__Entity__(row: Wire__Entity__): __Entities__Service.__Entity__ {
  return {
    id: row.id,
    name: row.display_name,
    status: to__Entity__Status(row.status),
    createdAtEpochSeconds: row.created_at?.seconds ?? 0,
  };
}
