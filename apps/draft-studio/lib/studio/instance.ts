import { workspaceDatabasePath } from "../storage-layout";
import { StudioRepository } from "./repository";
const globals = globalThis as typeof globalThis & { __draftStudioRepository?: StudioRepository };
export function studioRepository() { return globals.__draftStudioRepository ??= new StudioRepository(workspaceDatabasePath); }
