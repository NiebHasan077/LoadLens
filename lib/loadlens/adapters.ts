import type { FixedEvent, ImportedTaskDraft } from "./types.ts";

export interface SourceAdapter<T> {
  load(): Promise<T[]>;
}

export class MockUniversityScheduleAdapter
  implements SourceAdapter<FixedEvent>
{
  constructor(private readonly fixtures: FixedEvent[]) {}

  async load(): Promise<FixedEvent[]> {
    return structuredClone(this.fixtures);
  }
}

export class MockCanvasAdapter implements SourceAdapter<ImportedTaskDraft> {
  constructor(private readonly fixtures: ImportedTaskDraft[]) {}

  async load(): Promise<ImportedTaskDraft[]> {
    return structuredClone(this.fixtures);
  }
}

