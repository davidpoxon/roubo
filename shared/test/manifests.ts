/** The YAML of a valid manifest for a host in `roubo`, with one key that no host knows. */
export function manifestWithUnknownKey(id: string, roubo: string, unknownKey: string): string {
  return `id: ${id}
name: ${id}
version: 1.0.0
description: Declares a field this host does not know
kind: integration
roubo: ${roubo}
entry: ./index.js
${unknownKey}:
  - /opt/thing
permissions:
  network:
    hosts: []
  credentials:
    slots: []
  filesystem:
    paths: []
  processes: false
`;
}
