{{/*
Light module updater: the parts that author and public share for extra sources
and SSH keys. Extra sources are keyed by name; Helm ranges over a map in key
order, which is also the order in which they lose a module name clash.
*/}}

{{/*
SSH keys of all sources as {"keys": [{volume, secret, file}]}. `file` is the
path below the ssh-key-copy volume: the main key keeps id_rsa, the key of an
extra source goes to sources/<name>/id_rsa. The volumes of extra sources get a
prefix of their own, so no source name can collide with ssh-key-copy.
*/}}
{{- define "mgnl.lightModuleUpdater.sshKeys" -}}
{{- $lmu := .Values.magnoliaLightModuleUpdater -}}
{{- $keys := list -}}
{{- if or $lmu.privateKey $lmu.externalSecret.enabled -}}
{{- $keys = append $keys (dict "volume" "ssh-key" "secret" (printf "%s-light-module-updater" (include "mgnl.name" .)) "file" "id_rsa") -}}
{{- end -}}
{{- range $name, $source := $lmu.extraSources -}}
{{- if or $source.privateKey (dig "externalSecret" "enabled" false $source) -}}
{{- $keys = append $keys (dict "volume" (printf "ssh-key-source-%s" $name) "secret" (printf "%s-light-module-updater-%s" (include "mgnl.name" $) $name) "file" (printf "sources/%s/id_rsa" $name)) -}}
{{- end -}}
{{- end -}}
{{- toYaml (dict "keys" $keys) -}}
{{- end -}}

{{/*
Whether any source has an SSH key, i.e. whether the key init container runs.
*/}}
{{- define "mgnl.lightModuleUpdater.hasSshKeys" -}}
{{- if (include "mgnl.lightModuleUpdater.sshKeys" . | fromYaml).keys -}}true{{- end -}}
{{- end -}}

{{/*
Whether an extra source has its own SSH key, i.e. whether the updater mounts
the sources directory.
*/}}
{{- define "mgnl.lightModuleUpdater.hasExtraSshKeys" -}}
{{- range (include "mgnl.lightModuleUpdater.sshKeys" . | fromYaml).keys -}}
{{- if ne .volume "ssh-key" -}}true{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Shell command of the key init container: copy every key into the emptyDir the
updater reads, owned by the updater user and with the trailing newline OpenSSH
insists on.
*/}}
{{- define "mgnl.lightModuleUpdater.sshKeyInitCommand" -}}
{{- $commands := list -}}
{{- range (include "mgnl.lightModuleUpdater.sshKeys" . | fromYaml).keys -}}
{{- $target := printf "/tmp/ssh-key-copy/%s" .file -}}
{{- if ne .file "id_rsa" -}}
{{- $commands = append $commands (printf "mkdir -p %s" (dir $target)) -}}
{{- end -}}
{{- $commands = append $commands (printf "cat /tmp/%s/id_rsa > %s && echo >> %s && chown 1001:1001 %s && chmod 600 %s" .volume $target $target $target $target) -}}
{{- end -}}
{{- join " && " $commands -}}
{{- end -}}

{{/*
volumeMounts of the key init container, one per key.
*/}}
{{- define "mgnl.lightModuleUpdater.sshKeyInitMounts" -}}
{{- range (include "mgnl.lightModuleUpdater.sshKeys" . | fromYaml).keys }}
- name: {{ .volume }}
  mountPath: /tmp/{{ .volume }}
  readOnly: true
{{- end }}
{{- end -}}

{{/*
Secret volumes of the keys, one per key.
*/}}
{{- define "mgnl.lightModuleUpdater.sshKeyVolumes" -}}
{{- range (include "mgnl.lightModuleUpdater.sshKeys" . | fromYaml).keys }}
- name: {{ .volume }}
  secret:
    secretName: {{ .secret }}
    defaultMode: 0400
    items:
      - key: private-key
        path: id_rsa
{{- end }}
{{- end -}}

{{/*
EXTRA_SOURCES for the updater: a JSON array in key order. Empty without extra
sources, so existing installations render unchanged.
*/}}
{{- define "mgnl.lightModuleUpdater.extraSourcesEnv" -}}
{{- $sources := list -}}
{{- range $name, $source := .Values.magnoliaLightModuleUpdater.extraSources -}}
{{- if or (eq $name "main") (not (regexMatch "^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$" $name)) -}}
{{- fail (printf "magnoliaLightModuleUpdater.extraSources.%s: use up to 32 lowercase letters, digits and dashes, and not the name main" $name) -}}
{{- end -}}
{{- $entry := dict "name" $name "repoUrl" (required (printf "magnoliaLightModuleUpdater.extraSources.%s.repoUrl is required" $name) $source.repoUrl) "sourceDir" (required (printf "magnoliaLightModuleUpdater.extraSources.%s.sourceDir is required" $name) $source.sourceDir) "branch" ($source.branch | default "master") -}}
{{- if or $source.privateKey (dig "externalSecret" "enabled" false $source) -}}
{{- $_ := set $entry "sshKeyPath" (printf "/home/node/.ssh/sources/%s/id_rsa" $name) -}}
{{- end -}}
{{- $sources = append $sources $entry -}}
{{- end -}}
{{- if $sources }}
- name: EXTRA_SOURCES
  value: {{ toJson $sources | quote }}
{{- end }}
{{- end -}}
