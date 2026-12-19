const $ = (id) => document.getElementById(id);
let device = null;
let toastTimer;

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3800);
}

function setConnected(connected) {
  document.body.classList.toggle('connected', connected);
  $('connection-label').textContent = connected ? 'Connecté' : 'Déconnecté';
  $('device-state').textContent = connected ? 'Lien Bluetooth établi. Exploration BLE en cours.' : 'Connectez-vous pour consulter ses informations.';
  $('data-state').textContent = connected ? 'Connecté · données à identifier' : 'En attente';
  $('connect').innerHTML = connected ? '<span class="bt-icon">⌁</span> Déconnecter' : '<span class="bt-icon">⌁</span> Connecter en Bluetooth';
}

function uuidLabel(uuid, name) {
  const known = {
    '0000180f-0000-1000-8000-00805f9b34fb': 'Batterie standard (180F)',
    '0000180a-0000-1000-8000-00805f9b34fb': 'Informations fabricant (180A)',
    '00001800-0000-1000-8000-00805f9b34fb': 'Service générique (1800)',
    '00001801-0000-1000-8000-00805f9b34fb': 'Attributs génériques (1801)',
    '69400001-b5a3-f393-e0a9-e50e24dcca99': 'Robooter · service fauteuil (candidat)',
    '69400002-b5a3-f393-e0a9-e50e24dcca99': 'Robooter · caractéristique (candidat)',
    '69400003-b5a3-f393-e0a9-e50e24dcca99': 'Robooter · caractéristique (candidat)',
    '69400004-b5a3-f393-e0a9-e50e24dcca99': 'Robooter · caractéristique (candidat)',
    '69401001-b5a3-f393-e0a9-e50e24dcca99': 'Robooter · service additionnel (candidat)',
    '69401002-b5a3-f393-e0a9-e50e24dcca99': 'Robooter · caractéristique (candidat)',
    '69401003-b5a3-f393-e0a9-e50e24dcca99': 'Robooter · caractéristique (candidat)'
  };
  return name || known[uuid.toLowerCase()] || uuid;
}

async function inspectDevice(connectedDevice) {
  const target = $('services');
  target.innerHTML = '<span class="empty">Lecture des services BLE…</span>';
  try {
    const services = await connectedDevice.gatt.getPrimaryServices();
    target.innerHTML = '';
    for (const service of services) {
      const block = document.createElement('div');
      block.className = 'service';
      const title = document.createElement('b');
      title.textContent = uuidLabel(service.uuid, service.name);
      block.append(title);
      const chars = await service.getCharacteristics();
      for (const characteristic of chars) {
        const row = document.createElement('div');
        row.className = 'char';
        const props = ['read','write','notify','indicate'].filter(p => characteristic.properties[p]).join(' · ') || 'aucune propriété publiée';
        row.innerHTML = `<code></code><br><span></span>`;
        row.querySelector('code').textContent = characteristic.uuid;
        row.querySelector('span').textContent = props;
        block.append(row);
        if (service.uuid.toLowerCase() === '0000180f-0000-1000-8000-00805f9b34fb' && characteristic.uuid.toLowerCase() === '00002a19-0000-1000-8000-00805f9b34fb' && characteristic.properties.read) {
          try {
            const value = await characteristic.readValue();
            const percent = value.getUint8(0);
            $('battery').innerHTML = `${percent}<small>%</small>`;
            $('battery-meter').style.width = `${Math.max(0, Math.min(percent, 100))}%`;
          } catch { /* La lecture batterie peut être refusée par le fauteuil. */ }
        }
      }
      target.append(block);
    }
    if (!services.length) target.innerHTML = '<span class="empty">Aucun service publié. Déconnectez puis reconnectez le fauteuil déverrouillé.</span>';
    $('device-state').textContent = 'Connecté. Services repérés : ' + services.length + '.';
    showToast(`Connexion établie · ${services.length} service(s) BLE détecté(s)`);
  } catch (error) {
    target.innerHTML = '<span class="empty">Connexion établie, mais le navigateur ne permet pas de lire la liste des services. Vérifiez le mode développeur BLE.</span>';
    showToast('Connexion établie, exploration BLE limitée par le navigateur.');
  }
}

async function connect() {
  if (device?.gatt?.connected) {
    device.gatt.disconnect();
    return;
  }
  if (!navigator.bluetooth) {
    showToast('Bluetooth Web indisponible. Ouvrez cette page dans un navigateur iPhone compatible BLE.');
    return;
  }
  $('connect').disabled = true;
  try {
    device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [
        'battery_service', 'device_information',
        '69400001-b5a3-f393-e0a9-e50e24dcca99',
        '69401001-b5a3-f393-e0a9-e50e24dcca99'
      ]
    });
    device.addEventListener('gattserverdisconnected', () => {
      setConnected(false);
      $('services').innerHTML = '<span class="empty">Déconnecté.</span>';
      $('device-name').textContent = 'Votre fauteuil';
    });
    $('device-name').textContent = device.name || 'Robooter E60 GT';
    $('device-state').textContent = 'Connexion au fauteuil…';
    await device.gatt.connect();
    setConnected(true);
    await inspectDevice(device);
  } catch (error) {
    if (error.name !== 'NotFoundError' && error.name !== 'AbortError') showToast('Connexion impossible : ' + (error.message || 'vérifiez le fauteuil et les permissions BLE.'));
    $('device-state').textContent = 'Connexion non établie. Vérifiez que le fauteuil est allumé et déverrouillé.';
  } finally {
    $('connect').disabled = false;
  }
}

$('connect').addEventListener('click', connect);
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
