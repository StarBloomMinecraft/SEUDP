//An example SEUDP Server module from StarBloom API

import { world, system } from "@minecraft/server";

const plugins = {} ;

class seudpNetworkError extends Error {
    constructor(message, datapack) {
        super(message);
        this.name = this.constructor.name;
        this.message = `${message}\nDataPack:${datapack}`;
        this.stack = new Error().stack;
    }
}

function generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
        const r = (Math.random() * 16) | 0;
        const v = c === 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}

class seudpUnexpectedTypeError extends Error {
    constructor(message, type) {
        super(message);
        this.name = this.constructor.name;
        this.message = `${message}\nUnexpected type "${type}" to parse, allowed type: "undefined","boolean","number","string" (or array / object only include them)`;
        this.stack = new Error().stack;
    }
}

export class seudpServer {
    #promises = new Map(); // 存储等待回复的 Promise
    #timeout = 5000;      // 默认超时时间（毫秒）

    constructor() {
        system.afterEvents.scriptEventReceive.subscribe(({ id, message }) => {
            try {
                if (id !== "seudp:udp") return;

                const datapack = JSON.parse(message);

                if (datapack.receiver !== `seudp:server`) return;

                if (datapack.replyfor) {
                    const pending = this.#promises.get(datapack.replyfor);
                    if (pending) {
                        pending.resolve(datapack.value);
                        this.#promises.delete(datapack.replyfor);
                    }
                }

                switch (datapack.type) {
                    case "register_plugin":

                        const pluginStatus = JSON.parse(world.getDynamicProperty("starbloom:plugin_status") ?? "{}");

                        const id = `${datapack.value.namespace}:${datapack.value.name}`;

                        if (plugins[id]) {
                            this.reply(datapack.sender, datapack.uuid, null);
                            throw new seudpNetworkError(
                                `"${datapack.namespace}:${datapack.name}" have already registered`,
                                datapack
                            );
                        } else {
                            plugins[id] = datapack.value;

                            if (!pluginStatus[id]) pluginStatus[id] = {
                                enabled:true
                            }

                            console.warn(`[SEUDP Server] Plugin "${id}" successfully registered"`);
                            this.reply(datapack.sender, datapack.uuid, pluginStatus[id].enabled);

                            world.setDynamicProperty("starbloom:plugin_status", JSON.stringify(pluginStatus))
                        }
                        break

                    case "quest_entity_property":
                        const entity = world.getEntity(datapack.value.id)

                        if (!entity) {
                            this.reply(datapack.sender, datapack.uuid, undefined);
                        } else {
                            const parts = datapack.value.property.split(".");

                            let result = entity;

                            parts.forEach(pr => {
                                result = result[pr];
                            })

                            if (!allowedDataTransportTypes.includes(typeof result)) {
                                this.reply(datapack.sender, datapack.uuid, undefined);
                            } else {
                                this.reply(datapack.sender, datapack.uuid, result);
                            }
                        }

                        break
                }

            } catch (error) {
                throw new seudpNetworkError(error, message);
            }
        });
    }

    safeStringify(datapack) {
        const pathStack = ['root'];
        const visited = new WeakSet();

        return JSON.stringify(datapack, function (key, value) {
            const parentPath = pathStack[pathStack.length - 1];
            const currentPath = key ? `${parentPath}.${key}` : parentPath;

            if (value !== null && typeof value === 'object') {
                if (visited.has(value)) {
                    throw new seudpUnexpectedTypeError(
                        `Circular reference detected at "${currentPath}"`,
                        "circular"
                    );
                }
                visited.add(value);
                pathStack.push(currentPath);
            }

            const type = typeof value;
            if (type === 'function') {
                throw new seudpUnexpectedTypeError(
                    `Unexpected function at "${currentPath}"`,
                    "function"
                );
            }
            if (type === 'symbol') {
                throw new seudpUnexpectedTypeError(
                    `Unexpected symbol at "${currentPath}"`,
                    "symbol"
                );
            }
            if (type === 'bigint') {
                throw new seudpUnexpectedTypeError(
                    `Unexpected bigint at "${currentPath}"`,
                    "bigint"
                );
            }
            if (type === 'number' && !Number.isFinite(value)) {
                throw new seudpUnexpectedTypeError(
                    `Invalid number at "${currentPath}": ${value} is not JSON-serializable`,
                    "number"
                );
            }

            return value;
        });
    }

    sendPacket(datapack, timeout = this.#timeout) {
        return new Promise((resolve, reject) => {
            const uuid = generateUUID();
            datapack.uuid = uuid;
            datapack.sender = "seudp:server";

            const timer = system.runTimeout(() => {
                this.#promises.delete(uuid);
                reject(new seudpNetworkError(
                    `Request timeout after ${timeout}ms`,
                    this.safeStringify(datapack)
                ));
            }, Math.ceil(timeout / 50)); // Minecraft tick ≈ 50ms

            this.#promises.set(uuid, {
                resolve: (data) => {
                    system.clearRun(timer);
                    resolve(data);
                },
                reject
            });

            system.run(() => {
                world.getDimension("overworld").runCommand(
                    `scriptevent seudp:udp ${this.safeStringify(datapack)}`
                );
            });
        });
    }

    sendPacketNoWait(datapack) {
        system.run(() => {
            world.getDimension("overworld").runCommand(
                `scriptevent seudp:udp ${this.safeStringify(datapack)}`
            );
        });
    }

    reply(receiver, uuid, value) {
        const datapack = {
            type:"response",
            uuid: generateUUID(),
            replyfor: uuid,
            sender: "seudp:server",
            receiver: receiver,
            value:value
        }

        this.sendPacketNoWait(datapack);
    }

    setPluginEnabled(id, isEnabled) {
        const pluginStatus = JSON.parse(world.getDynamicProperty("starbloom:plugin_status") ?? "{}");

        Object.keys(pluginStatus).forEach(key => {
            if (!plugins[key]) delete pluginStatus[key];
        });

        if (typeof id !== "string") throw TypeError(`argument "isEnabled" must be string!`)
        if(typeof isEnabled !== "boolean") throw TypeError(`argument "isEnabled" must be boolean!`)

        if (!pluginStatus[id]) return false;

        pluginStatus[id].enabled = isEnabled;

        world.setDynamicProperty("starbloom:plugin_status",JSON.stringify(pluginStatus))

        return true;
    }
}


export function findPlayerByName(name) {
    const searchName = name.toLowerCase().replaceAll(" ", "-");

    let player;

    for (const pl of world.getPlayers()) {
        const lowercaseName = pl.name.toLowerCase().replaceAll(" ", "-");
        const lowercaseNameTag = pl.nameTag.toLowerCase().replaceAll(" ", "-");
        if (searchName !== lowercaseName && searchName !== lowercaseNameTag) continue;

        // Found a valid player
        player = pl;
        break;
    }

    return player;
}

export function findPlayerByID(id) {

    let player;

    for (const pl of world.getPlayers()) {
        if (pl.id!==id) continue;

        // Found a valid player
        player = pl;
        break;
    }

    return player;
}

export const seNetwork = new seudpServer();

const customDimensions = [
	"starbloom:dm_1_void",
	"starbloom:dm_2_void",
	"starbloom:dm_3_void",
	"starbloom:dm_4_void",
	"starbloom:dm_5_void"
]

system.beforeEvents.startup.subscribe((startupOptions) => {

    console.warn(`StarBloom API Initializing...`);

    customDimensions.forEach(d => {
        startupOptions.dimensionRegistry.registerCustomDimension(d);
    });

    startupOptions.customCommandRegistry.registerEnum("starbloom:pluginOptions", [
        "list",
        "enabled",
        "status"
    ]);

    startupOptions.customCommandRegistry.registerCommand(
        {
            name: "starbloom:plugin",
            cheatsRequired: true,
            description: "Check and operate plugins",
            mandatoryParameters: [
                { name: "starbloom:pluginOptions", type: "Enum" }
            ],
            optionalParameters: [
                { name: "id", type: "String" },
                { name: "enabled", type: "Boolean" }
            ],
            permissionLevel: 3
        }, (origin,option,id,status) => {
            const caller = origin.sourceEntity;

            if (caller?.typeId === "minecraft:player" || origin.sourceType === "Server") {

                const pluginStatus = JSON.parse(world.getDynamicProperty("starbloom:plugin_status") ?? "{}");

                switch (option) {
                    case "list":
                        let msg = "§7[SEUDP Plugin List]",count=0;
                        Object.entries(plugins).forEach(([key, value]) => {
                            msg += `\n${(pluginStatus[key]?.enabled ?? true) ? "§a◆ §d" : "§7◆ §c"}${key} §e| §b${value.description}`
                            count++
                        })

                        msg += `\n§e${count} plugins in total`

                        return { status: 0, message: msg }

                    case "enabled":
                        if (!id || status === undefined) return { status: 1, message: `§c[StarBloom] args "id" and "status" are required` };

                        if (seNetwork.setPluginEnabled(id, status)) {
                            return { status: 0, message: `§a[StarBloom] Successfully set plugin state "${id}" to ${status ? "§aenabled" : "§cdisabled"}\n§e[StarBloom] To apply this change, please "/reload"` };
                        } else {
                            return { status: 1, message: `§c[StarBloom] plugin "${id}" is not registered!` };
                        }
                }
            } else {
                return { status: 1, message:`§c[StarBloom] must origin from HostPlayer or Server`}
            }
        }
    );

    const permissionLevel = [
        "any",
        "op",
        "admin",
        "host",
        "owner"
    ];

    startupOptions.customCommandRegistry.registerEnum("starbloom:permission_level", permissionLevel);

    startupOptions.customCommandRegistry.registerCommand(
        {
            name: "starbloom:setpermission",
            cheatsRequired: false,
            description: "set permission for a player",
            mandatoryParameters: [
                { name: "player", type: "PlayerSelector" },
                { name: "starbloom:permission_level", type: "Enum" }
            ],
            permissionLevel: 3
        },
        (origin, targetRaw, permission) => {
            if (targetRaw.length > 1) return { status: 1, message: "§c[StarBloom] Too many targets expected 1" };
            else if (targetRaw.length < 1) return { status: 1, message: "§c[StarBloom] Could not found that player" };

            const target = world.getEntity(targetRaw[0].id);

            const perm = permissionLevel.indexOf(permission);

            if (!perm) return { status: 1, message: `§c[StarBloom] Permission "${permission}" is invalid` };

            const preCPL = target.commandPermissionLevel;

            system.run(async () => {
                target.commandPermissionLevel = perm;
                target.sendMessage(`§e[StarBloom] The host has set your permission to: ${permission}`);
            })

            return { status: 0, message: `§a[StarBloom] Permission of ${target.name} has changed from ${permissionLevel[preCPL]} to ${permission}` };
        }
    );
});
