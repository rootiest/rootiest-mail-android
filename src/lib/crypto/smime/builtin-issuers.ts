// The issuers the Rootiest build trusts by itself, as the webmail's
// Encryption plugin trusts them from its admin setting `trustedIssuers`:
// the Rootiest S/MIME Root (rootiest/rootiest-infra#342), published at
// https://rootiest.fyi/keys/rootiest-smime-root.pem. Its name constraints
// permit addresses at the Rootiest domains only, so it vouches for nobody
// else. The member can't remove it; they can add issuers of their own.

/** SHA-256 over the DER, as computeFingerprint writes it. */
export const ROOTIEST_SMIME_ROOT_FINGERPRINT =
  '6b:85:2e:76:23:2a:07:b4:a9:59:6b:e6:9d:6b:a1:b4:4c:e9:2f:9d:27:70:71:ed:b1:7b:9a:1f:67:c0:f7:bf';

export const ROOTIEST_SMIME_ROOT_PEM = `
-----BEGIN CERTIFICATE-----
MIICRzCCAcygAwIBAgIRAOqEsAb9ZR2I1CYOVxvytRswCgYIKoZIzj0EAwMwMjER
MA8GA1UECgwIUm9vdGllc3QxHTAbBgNVBAMMFFJvb3RpZXN0IFMvTUlNRSBSb290
MB4XDTI2MTIxMjIzNDk0OFoXDTQ2MTIxMjIzNDk0OFowMjERMA8GA1UECgwIUm9v
dGllc3QxHTAbBgNVBAMMFFJvb3RpZXN0IFMvTUlNRSBSb290MHYwEAYHKoZIzj0C
AQYFK4EEACIDYgAE9kFkhoD0H5YwIU6D/Pgfj2VtaXXzF1Z9WuKTJXt4LzaVXUSK
hx8fu0Tv6pptL96DooyVYRdr0duxJBAv4nKHiYmHfIyUzcTBs179oijyATiqjDb9
B/aWWxYiclbNV37bo4GlMIGiMBIGA1UdEwEB/wQIMAYBAf8CAQEwDgYDVR0PAQH/
BAQDAgEGMB0GA1UdDgQWBBTSckYZjt9roV7CN1HP2NYDQYEi3jBdBgNVHR4BAf8E
UzBRoE8wDoEMcm9vdGllc3Qub3JnMA6BDHJvb3RpZXN0LmZ5aTANgQtyb290aWVz
dC5tZTAOgQxyb290aWVzdC5kZXYwDoEMcm9vdGllc3QuY29tMAoGCCqGSM49BAMD
A2kAMGYCMQD/t+oLDk/YtIuet+1gFG97Myys0y+QaefNAU7grfx67OQHnvR3ICe8
FaDMMZ+MLkACMQCCX9D1bqasvc+dTgZYB0OyNLNG00S/x5ivMVxeH8q+D+Uh3OBl
15OMMsB/vz+N9+U=
-----END CERTIFICATE-----
`;
