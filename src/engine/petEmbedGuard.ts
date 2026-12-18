export function shouldEnablePetBridges(search: string): boolean {
  return new URLSearchParams(search).get('stage') !== '1';
}
