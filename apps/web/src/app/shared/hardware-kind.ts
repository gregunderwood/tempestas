import type { Node } from '@tempestas/domain';

export function labelHardware({ isController }: Node): string {
  return isController ? 'Controller' : 'Agent';
}
