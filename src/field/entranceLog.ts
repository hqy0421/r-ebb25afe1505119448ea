import type { Region } from '../pack/catalog';
import type { DeviceStorage } from '../pack/installed';
import type { EntranceClosure } from '../entrances/model';

export const entranceStorageKey = 'trailkind.entrance-closures.v1';

function validTime(time: unknown): time is number {
  return typeof time === 'number' && Number.isSafeInteger(time) &&
    Math.abs(time) <= 8_640_000_000_000_000;
}

function valid(record: unknown): record is EntranceClosure {
  if (typeof record !== 'object' || record === null) return false;
  const row = record as Partial<EntranceClosure>;
  return typeof row.id === 'string' && row.id.length > 0 &&
    typeof row.regionId === 'string' && row.regionId.length > 0 &&
    typeof row.revision === 'number' && Number.isSafeInteger(row.revision) && row.revision > 0 &&
    typeof row.entranceId === 'string' && row.entranceId.length > 0 &&
    typeof row.note === 'string' && row.note.trim().length > 0 &&
    validTime(row.startsAt) && validTime(row.endsAt) && row.endsAt > row.startsAt;
}

export type NewEntranceClosure = Pick<EntranceClosure, 'note' | 'startsAt' | 'endsAt'>;

/**
 * Device-stored time-windowed closures for individual entrances. Mirrors
 * FieldLog: records survive region removal and are scoped to a region revision.
 */
export class EntranceLog {
  constructor(private readonly device: DeviceStorage) {}

  async read(): Promise<EntranceClosure[]> {
    const raw = await this.device.getItem(entranceStorageKey);
    if (raw === null) return [];
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries) || !entries.every(valid) ||
        new Set(entries.map(row => row.id)).size !== entries.length) {
      throw new Error('Entrance closures could not be read.');
    }
    return entries;
  }

  async add(region: Region, entranceId: string,
            input: NewEntranceClosure): Promise<EntranceClosure[]> {
    const records = await this.read();
    const base = [region.id, region.revision, entranceId, input.startsAt].join('/');
    let serial = 1;
    while (records.some(row => row.id === base + '/' + serial)) serial++;
    const record: EntranceClosure = {
      ...input,
      note: input.note.trim(),
      id: base + '/' + serial,
      regionId: region.id,
      revision: region.revision,
      entranceId,
    };
    if (!valid(record) || !region.entrances?.some(entrance => entrance.id === entranceId)) {
      throw new Error('Choose an entrance and enter a valid closure window.');
    }
    return this.persist([...records, record]);
  }

  async withdraw(id: string): Promise<EntranceClosure[]> {
    return this.persist((await this.read()).filter(row => row.id !== id));
  }

  private async persist(records: EntranceClosure[]): Promise<EntranceClosure[]> {
    await this.device.setItem(entranceStorageKey, JSON.stringify(records));
    return records;
  }
}
