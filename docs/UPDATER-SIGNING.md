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
`SWIPELATE_UPDATER_PUBLIC_KEY`. The release workflow passes it to every
Windows/macOS build before compiling Rust. It is embedded in the binary;
release metadata and runtime environment cannot replace it. Keep the private
PEM offline, or have the owner provision a protected CI signing secret.

After collecting all final installer assets, produce the exact checksum file
using the stable release asset names, then sign its bytes without rewriting it:

```sh
sha256sum Swipelate-Setup-x64.exe Swipelate-macOS-AppleSilicon.dmg > SHA256SUMS.txt
openssl pkeyutl -sign -rawin -inkey updater-private.pem -in SHA256SUMS.txt -out SHA256SUMS.txt.sig
openssl pkeyutl -verify -rawin -pubin -inkey updater-public.pem -in SHA256SUMS.txt -sigfile SHA256SUMS.txt.sig
```

CI should run signing only for protected release tags, materialize the secret
in a restricted temporary file with shell tracing disabled, remove it in an
always-run cleanup step, and upload both checksum files alongside installers.
The `.sig` is the raw 64-byte detached Ed25519 signature, not base64 or a
signature of a separately calculated hash. Publish only after verification.
The release workflow refuses publication when the variable is nonempty and
`SHA256SUMS.txt.sig` is missing or empty. Signing still needs an owner-provisioned
step before publication; no private signing secret is configured by this change.

Rollout: configure the public key in a release before relying on enforcement
in installed clients; keep signing all subsequent releases with that key.
Key rotation needs a deliberate client trust migration. Unsigned legacy
clients still trust checksum-only updates. Signatures authenticate assets;
they do not by themselves provide rollback protection.

Verification uses [ed25519-dalek strict verification](https://docs.rs/ed25519-dalek/2.2.0/ed25519_dalek/struct.VerifyingKey.html#method.verify_strict).
