<!-- Filed as https://github.com/perminder-klair/subwave/issues/2623 -->

## Piper fails on every line with "aɪ": the bundled 2023 binary rejects the default voice's phoneme map

**Version:** 1.37.0 (`subwave-aio-heavy:latest`), amd64.

### What happens

Settings → Moods → Speech → **Test corrections** (which uses the station's default voice, Piper) fails on the word "time":

```
Piper exited null: [piper] [error] "aɪ" is not a single codepoint (ids=161,)
terminate called after throwing an instance of 'std::runtime_error'
  what():  Phonemes must be one codepoint (phoneme id map)
```

It also failed on "change -in" (a speech correction for "Changin'"). Piper is the default engine and the fallback for Kokoro and cloud voices, so with this voice the fallback can't speak, at least for any line with that vowel.

### Why

`docker/Dockerfile.aio` installs the Piper **2023.11.14-2** C++ binary, but downloads the default voice from the **current** `rhasspy/piper-voices` `main`:

```
ARG PIPER_VERSION=2023.11.14-2
…/piper-voices/resolve/main/en/en_GB/alan/medium/en_GB-alan-medium.onnx.json
```

The voice config fetched now has multi-codepoint keys in `phoneme_id_map`:

```
$ docker exec subwave grep -c '"aɪ"' /opt/piper/voices/en_GB-alan-medium.onnx.json
2
```

The 2023 binary requires every key to be a single codepoint, so it aborts.

### Suggested fix

Either:
- pin the voice download to a `piper-voices` revision whose `phoneme_id_map` the 2023 binary accepts (instead of `main`), or
- move to the current Piper release (piper1-gpl) that reads the new map.

Pinning the revision would also stop a future upstream change from breaking the build the same way.
