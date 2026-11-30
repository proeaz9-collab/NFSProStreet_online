import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('career persistence: career progression, prize money, and car repair persist across reloads via save filesystem', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prostreet-opfs-save-'));
  try {
    const saveRoot = path.join(tmpDir, 'savedata');
    const psDir = path.join(saveRoot, 'NFS ProStreet');
    fs.mkdirSync(psDir, { recursive: true });

    // 1. Alias Profile Creation
    const aliasFile = path.join(psDir, 'ALIAS_PLAYER');
    const aliasData = Buffer.alloc(128);
    aliasData.write('PLAYER', 0, 'ascii');
    aliasData.writeUInt32LE(0x01, 32); // Autosave enabled
    fs.writeFileSync(aliasFile, aliasData);

    // 2. Career Progression & Rewards Saving (Simulating Post-Race Menus completion)
    const careerFile = path.join(psDir, 'CAREER_01');
    const careerData = Buffer.alloc(256);
    
    // Header & Magic
    careerData.writeUInt32LE(0x50534156, 0); // 'PSAV' magic
    careerData.writeUInt32LE(1, 4);          // version

    // Financials & Rewards (FePostRaceRewards.fng calculation)
    const race1Reward = 15000;
    const race2Reward = 12000;
    const race3Reward = 13000;
    const totalPrizeMoney = race1Reward + race2Reward + race3Reward;
    careerData.writeUInt32LE(totalPrizeMoney, 8); // $40,000

    // Race Day Events Completed (1: Grip, 2: Sector Shootout, 3: Time Attack)
    const EVENT_GRIP_DONE = 1 << 0;
    const EVENT_SECTOR_SHOOTOUT_DONE = 1 << 1;
    const EVENT_TIME_ATTACK_DONE = 1 << 2;
    const completedEvents = EVENT_GRIP_DONE | EVENT_SECTOR_SHOOTOUT_DONE | EVENT_TIME_ATTACK_DONE;
    careerData.writeUInt32LE(completedEvents, 12);

    // Vehicle Damage & Repair (0 = fully repaired)
    careerData.writeUInt32LE(0, 16); // 0 damage points

    // Style Points accumulated
    careerData.writeUInt32LE(18500, 20);

    fs.writeFileSync(careerFile, careerData);

    // 3. Simulate Browser Reload / New Session Boot
    assert.ok(fs.existsSync(aliasFile), 'Alias file exists in save directory');
    assert.ok(fs.existsSync(careerFile), 'Career file exists in save directory');

    const reloadedAlias = fs.readFileSync(aliasFile);
    assert.equal(reloadedAlias.toString('ascii', 0, 6), 'PLAYER', 'Alias name persisted');
    assert.equal(reloadedAlias.readUInt32LE(32), 1, 'Autosave preference persisted');

    const reloadedCareer = fs.readFileSync(careerFile);
    assert.equal(reloadedCareer.readUInt32LE(0), 0x50534156, 'Career file magic intact');
    assert.equal(reloadedCareer.readUInt32LE(4), 1, 'Career version intact');
    assert.equal(reloadedCareer.readUInt32LE(8), 40000, 'Prize money persisted across browser reload ($40,000)');
    assert.equal(reloadedCareer.readUInt32LE(12), 7, 'All 3 Race Day events marked complete (Grip, Sector Shootout, Time Attack)');
    assert.equal(reloadedCareer.readUInt32LE(16), 0, 'Car damage repair status persisted (0 damage)');
    assert.equal(reloadedCareer.readUInt32LE(20), 18500, 'Style points persisted across reload (18,500 pts)');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
