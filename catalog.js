/* bytefort.xyz service catalogue, shared by the homepage (script.js) and /status.
   Every Envoy vhost of the homelab. See CLAUDE.md "Services" before changing it. */
(function () {
  'use strict';
  // key = the subdomain, and the key maintenance uses (affectedServices).
  // probe = the service's name in the status API; null = not probed (LAN only).
  // access: public (open), signin (Authentik in front), lan (home LAN / NetBird only).
  // probe: the name in the status API. LAN services are checked from inside the homelab
  // (source 'inside'); when that feed is stale they read unknown, never up.
  var SERVICES = [
    { key: 'auth', name: 'Authentik', cat: 'access', access: 'public', probe: 'Authentik', desc: 'Single sign-on and passkeys for every service here.' },
    { key: 'vault', name: 'Vaultwarden', cat: 'access', access: 'public', probe: 'Vaultwarden', desc: 'Family password manager, with a cloud standby that takes over if home goes down.' },
    { key: 'netbird', name: 'NetBird', cat: 'access', access: 'public', probe: 'Netbird', desc: 'WireGuard mesh VPN: the way into the LAN-only services from anywhere.' },

    { key: 'jellyfin', name: 'Jellyfin', cat: 'media', access: 'public', probe: 'Jellyfin', desc: 'Movies and TV, streamed privately with hardware transcoding.' },
    { key: 'seerr', name: 'Jellyseerr', cat: 'media', access: 'public', probe: 'Jellyseerr', desc: 'Request a movie or show; it is found and added to Jellyfin.' },
    { key: 'ripper', name: 'Ripper', cat: 'media', access: 'signin', probe: 'Ripper', desc: 'Download video and audio from the web into the library.' },
    { key: 'sonarr', name: 'Sonarr', cat: 'media', access: 'lan', probe: 'Sonarr', desc: 'TV series automation.' },
    { key: 'radarr', name: 'Radarr', cat: 'media', access: 'lan', probe: 'Radarr', desc: 'Movie automation.' },
    { key: 'prowlarr', name: 'Prowlarr', cat: 'media', access: 'lan', probe: 'Prowlarr', desc: 'Indexer manager for Sonarr and Radarr.' },
    { key: 'bazarr', name: 'Bazarr', cat: 'media', access: 'lan', probe: 'Bazarr', desc: 'Subtitles, synced automatically to each release.' },
    { key: 'qbit', name: 'qBittorrent', cat: 'media', access: 'lan', probe: 'qBittorrent', desc: 'Downloads, on an isolated VM.' },

    { key: 'homeassistant', name: 'Home Assistant', cat: 'home', access: 'public', probe: 'Home Assistant', desc: 'Lights, speakers, climate and automations, with single sign-on.' },
    { key: 'frigate', name: 'Frigate', cat: 'home', access: 'signin', probe: 'Frigate', desc: 'Camera recorder with GPU object detection on 8 cameras.' },

    { key: 'monitoring', name: 'Checkmk', cat: 'ops', access: 'signin', probe: 'Checkmk', desc: 'Monitors every host, switch, disk and service; alerts feed the self-healer.' },
    { key: 'wazuh', name: 'Wazuh', cat: 'ops', access: 'signin', probe: 'Wazuh', desc: 'Security monitoring (SIEM) with an agent on every machine.' },
    { key: 'portainer', name: 'Portainer', cat: 'ops', access: 'signin', probe: 'Portainer', desc: 'Containers across all the VMs.' },
    { key: 'netbox', name: 'NetBox', cat: 'ops', access: 'signin', probe: 'NetBox', desc: 'Source of truth for devices, addresses and cabling.' },
    { key: 'pdm', name: 'Proxmox Datacenter Manager', cat: 'ops', access: 'lan', probe: 'Proxmox Datacenter Manager', desc: 'One view of both Proxmox hosts.' },
    { key: 'fleet', name: 'Fleet', cat: 'ops', access: 'lan', probe: 'Fleet', desc: 'Device management and inventory for the family computers.' },

    { key: 'speedtest', name: 'Speed Test', cat: 'network', access: 'signin', probe: 'Speed Test', desc: 'Measure your connection to the homelab.' },
    { key: 'pihole', name: 'Pi-hole', cat: 'network', access: 'lan', probe: 'Pi-hole', desc: 'Network-wide ad blocking, in a high-availability pair.' },
    { key: 'unifi', name: 'UniFi', cat: 'network', access: 'lan', probe: 'UniFi', desc: 'Wi-Fi access points.' },

    { key: 'n8n', name: 'n8n', cat: 'dev', access: 'signin', probe: 'n8n', desc: 'Workflow automation: daily digests, alerts and audits.' },
    { key: 'code', name: 'code-server', cat: 'dev', access: 'signin', probe: 'code-server', desc: 'VS Code in the browser.' },
    { key: 'gitlab', name: 'GitLab', cat: 'dev', access: 'lan', probe: 'GitLab', desc: 'Backup mirror of every GitHub repository.' }
  ];

  var CATS = [
    { id: 'access', label: 'Access & security' },
    { id: 'media', label: 'Media' },
    { id: 'home', label: 'Home' },
    { id: 'ops', label: 'Monitoring & operations' },
    { id: 'network', label: 'Network' },
    { id: 'dev', label: 'Automation & development' }
  ];
  window.BF_CATALOG = { SERVICES: SERVICES, CATS: CATS };
})();
