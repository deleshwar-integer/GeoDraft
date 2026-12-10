import type { FastifyReply } from 'fastify';
import { GEOJSON, type ArtifactMetadata, type RunDownload } from './run-contracts.ts';

export function catalogResponse(reply: FastifyReply, id: string, entries: ArtifactMetadata[]) {
  return reply.send(entries.map(({ name, label, type }) => ({
    name, label, type, url: '/api/runs/' + id + '/files/' + name,
  })));
}

export function artifactResponse(reply: FastifyReply, download: RunDownload) {
  if (download.type !== GEOJSON) reply.header('content-disposition', 'attachment; filename="' + download.name + '"');
  return reply.type(download.type).send(download.open());
}
