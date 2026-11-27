export const pairingQrState = { value: null };

export function setPairingQr(value) {
  pairingQrState.value = value;
}

export function clearPairingQr() {
  pairingQrState.value = null;
}
