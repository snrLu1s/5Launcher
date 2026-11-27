using System;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using BepInEx;
using HarmonyLib;
using Steamworks;
using Steamworks.Data;
using UnityEngine;

namespace FiveLauncher.Companion
{
    /// <summary>
    /// Client-only helper for 5Launcher: tells the launcher which Steam lobby this player is in, and
    /// joins a friend's lobby from the main menu when the launcher asks. Changes nothing in gameplay
    /// and is not needed by anyone else in the lobby.
    ///
    /// Talks to the launcher through files in BepInEx/5launcher:
    ///   status.json       written by the mod every few seconds while the game runs;
    ///   join.json         written by the launcher before starting the game: {"lobby":"&lt;id&gt;"};
    ///   join-result.json  written by the mod: joining / joined / failed with the game's own reason.
    /// </summary>
    [BepInPlugin("dev.fivelauncher.companion", "5Launcher Companion", "1.0.0")]
    public class CompanionPlugin : BaseUnityPlugin
    {
        private const float StatusEvery = 5f;
        /// <summary>The game gives up on lobby data after 7 s; joining itself can take a while longer.</summary>
        private const float JoinTimeout = 45f;

        internal static CompanionPlugin Instance;

        private string folder;
        private float nextStatus;
        private ulong pendingLobby;
        private bool joinStarted;
        private float joinDeadline;

        private void Awake()
        {
            Instance = this;
            folder = Path.Combine(Paths.BepInExRootPath, "5launcher");
            Directory.CreateDirectory(folder);
            TryDelete("status.json");
            new Harmony("dev.fivelauncher.companion").PatchAll(typeof(LoadingScreenPatch));
        }

        private void Update()
        {
            if (Time.unscaledTime >= nextStatus)
            {
                nextStatus = Time.unscaledTime + StatusEvery;
                Guard(WriteStatus);
            }
            Guard(PumpJoin);
        }

        private void OnApplicationQuit() => TryDelete("status.json");

        private void WriteStatus()
        {
            var network = GameNetworkManager.Instance;
            var lobby = network != null ? network.currentLobby : null;
            if (!lobby.HasValue)
            {
                TryDelete("status.json");
                return;
            }
            var value = lobby.Value;
            // "joinable" is lobby data the host flips when the ship lands; in orbit the lobby is open again.
            bool joinable = value.GetData("joinable") != "false";
            var round = StartOfRound.Instance;
            bool inRound = round != null && !round.inShipPhase;
            var json = new StringBuilder()
                .Append("{\"lobby\":\"").Append(value.Id.Value.ToString(CultureInfo.InvariantCulture))
                .Append("\",\"host\":").Append(network.isHostingGame ? "true" : "false")
                .Append(",\"joinable\":").Append(joinable ? "true" : "false")
                .Append(",\"inRound\":").Append(inRound ? "true" : "false")
                .Append(",\"members\":").Append(value.MemberCount)
                .Append(",\"max\":").Append(value.MaxMembers)
                .Append(",\"at\":").Append(DateTimeOffset.UtcNow.ToUnixTimeSeconds())
                .Append('}');
            WriteAtomic("status.json", json.ToString());
        }

        private void PumpJoin()
        {
            if (pendingLobby == 0)
            {
                pendingLobby = ReadJoinRequest();
                return;
            }
            var network = GameNetworkManager.Instance;
            if (!joinStarted)
            {
                // Only from the main menu, once Steam and the network manager are up.
                if (network == null || FindObjectOfType<MenuManager>() == null || !SteamClient.IsValid) return;
                joinStarted = true;
                joinDeadline = Time.unscaledTime + JoinTimeout;
                WriteResult("joining", "");
                var id = new SteamId { Value = pendingLobby };
                Logger.LogInfo($"Joining lobby {pendingLobby} for 5Launcher");
                // The game's own path: refreshes the lobby data, checks version, "already landed" and
                // a full lobby, and shows its own message if any of that fails.
                LobbySlot.JoinLobbyAfterVerifying(new Lobby(id), id);
                return;
            }
            if (network != null && network.currentLobby.HasValue && network.currentLobby.Value.Id.Value == pendingLobby)
            {
                Finish("joined", "");
            }
            else if (Time.unscaledTime > joinDeadline)
            {
                Finish("failed", "timeout");
            }
        }

        /// <summary>The game reports join failures on its loading screen; that text goes back to the launcher.</summary>
        internal void OnLoadingScreen(bool isLoading, string reason)
        {
            if (!joinStarted || isLoading) return;
            Finish("failed", reason ?? "");
        }

        private void Finish(string state, string message)
        {
            WriteResult(state, message);
            pendingLobby = 0;
            joinStarted = false;
        }

        private ulong ReadJoinRequest()
        {
            string path = Path.Combine(folder, "join.json");
            if (!File.Exists(path)) return 0;
            string text = File.ReadAllText(path);
            TryDelete("join.json");
            var match = Regex.Match(text, "\"lobby\"\\s*:\\s*\"?(\\d{1,20})");
            return match.Success && ulong.TryParse(match.Groups[1].Value, NumberStyles.None, CultureInfo.InvariantCulture, out ulong id) ? id : 0;
        }

        private void WriteResult(string state, string message)
        {
            string escaped = (message ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\n", " ");
            WriteAtomic(
                "join-result.json",
                $"{{\"lobby\":\"{pendingLobby}\",\"state\":\"{state}\",\"message\":\"{escaped}\",\"at\":{DateTimeOffset.UtcNow.ToUnixTimeSeconds()}}}");
        }

        private void WriteAtomic(string name, string content)
        {
            string path = Path.Combine(folder, name);
            string temp = path + ".tmp";
            File.WriteAllText(temp, content, new UTF8Encoding(false));
            if (File.Exists(path)) File.Delete(path);
            File.Move(temp, path);
        }

        private void TryDelete(string name)
        {
            try
            {
                File.Delete(Path.Combine(folder, name));
            }
            catch (IOException)
            {
            }
        }

        /// <summary>A helper must never break the game: anything unexpected is logged and skipped.</summary>
        private void Guard(Action action)
        {
            try
            {
                action();
            }
            catch (Exception error)
            {
                Logger.LogWarning(error);
                if (joinStarted) Finish("failed", error.Message);
            }
        }
    }

    [HarmonyPatch(typeof(MenuManager), nameof(MenuManager.SetLoadingScreen))]
    internal static class LoadingScreenPatch
    {
        [HarmonyPostfix]
        private static void Postfix(bool isLoading, string overrideMessage)
        {
            CompanionPlugin.Instance?.OnLoadingScreen(isLoading, overrideMessage);
        }
    }
}
