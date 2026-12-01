import { useEffect, useState } from 'react';

/** The `otpauth://` URI as a QR code; `uqr` loads only here, in its own chunk (as the dashboard). */
export function QrCode({ uri }: { uri: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void import('uqr').then(({ renderSVG }) => {
      if (live)
        setSvg(
          renderSVG(uri, { border: 0, whiteColor: 'transparent', blackColor: 'currentColor' }),
        );
    });
    return () => {
      live = false;
    };
  }, [uri]);
  return (
    <div
      className="qr"
      role="img"
      aria-label="QR code for your authenticator app"
      // The SVG is generated here from our own URI by `uqr`, never from user input.
      dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
    />
  );
}
