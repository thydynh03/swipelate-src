# Updater release signatures

The owner must generate and retain the private key. No private key is included
in the app or this repository. An unset `SWIPELATE_UPDATER_PUBLIC_KEY` preserves
legacy checksum-only updates. Once set at **build time**, missing, malformed,
or invalid signatures abort installation. An empty or whitespace-only key is
treated as unconfigured and preserves checksum-only updates.

On a trusted owner-controlled machine, using OpenSSL 3:

```sh
umask 077
openssl genpkey -algorithm ED25519 -out updater-private.pem
openssl pkey -in updater-private.pem -pubout -out updater-public.pem
openssl pkey -pubin -in updater-public.pem -outform DER -out updater-public.der
python3 -c "import base64; b=open('updater-public.der','rb').read(); assert len(b)==44 and b[:12].hex()=='302a300506032b6570032100'; print(base64.b64encode(b[12:]).decode())"
```

Set the printed base64 public value as the repository Actions **variable**
`SWIPELATE_UPDATER_PUBLIC_KEY`, and set the contents of `updater-private.pem`
as the repository Actions **secret** `SWIPELATE_UPDATER_PRIVATE_KEY` (with no
private key stored in the repository). The release workflow passes
`SWIPELATE_UPDATER_PUBLIC_KEY` to every Windows/macOS build before compiling
Rust. It is embedded in the binary; release metadata and runtime environment
cannot replace it.

After collecting all final installer assets, produce the exact checksum file
using the stable release asset names, then sign its bytes without rewriting it:

```sh
sha256sum Swipelate-Setup-x64.exe Swipelate-macOS-AppleSilicon.dmg > SHA256SUMS.txt
openssl pkeyutl -sign -rawin -inkey updater-private.pem -in SHA256SUMS.txt -out SHA256SUMS.txt.sig
openssl pkeyutl -verify -rawin -pubin -inkey updater-public.pem -in SHA256SUMS.txt -sigfile SHA256SUMS.txt.sig
```

When `SWIPELATE_UPDATER_PUBLIC_KEY` is non-empty, `.github/workflows/release.yml`
signs `SHA256SUMS.txt` on `publish` (triggered only by release tags or manual
maintainer dispatch) using `SWIPELATE_UPDATER_PRIVATE_KEY`: it disables shell
tracing (`set +x`), writes the PEM to a `0600` temporary file under
`RUNNER_TEMP`, signs `SHA256SUMS.txt` to `SHA256SUMS.txt.sig`, checks that the
detached Ed25519 signature is 64 raw bytes, verifies it against
`SWIPELATE_UPDATER_PUBLIC_KEY` (reconstructed into SPKI DER/PEM), removes the
temporary key files on exit and in an `if: always()` cleanup step, and uploads
`SHA256SUMS.txt.sig` alongside `SHA256SUMS.txt` and the installers. The
release workflow refuses publication when `SWIPELATE_UPDATER_PUBLIC_KEY` is
non-empty and `SWIPELATE_UPDATER_PRIVATE_KEY` or `SHA256SUMS.txt.sig` is
missing or empty. No private key is configured in the repository itself; the
owner must provision `SWIPELATE_UPDATER_PRIVATE_KEY` and
`SWIPELATE_UPDATER_PUBLIC_KEY` in repository settings before enabling signed
updates.

Rollout: configure the public key in a release before relying on enforcement
in installed clients; keep signing all subsequent releases with that key.
Key rotation needs a deliberate client trust migration. Unsigned legacy
clients still trust checksum-only updates. Signatures authenticate assets;
they do not by themselves provide rollback protection.

Verification uses [ed25519-dalek strict verification](https://docs.rs/ed25519-dalek/2.2.0/ed25519_dalek/struct.VerifyingKey.html#method.verify_strict).
