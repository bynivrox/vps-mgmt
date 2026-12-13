using System.Text.Json.Nodes;

namespace Nivrox.Core;

/// <summary>
/// Tolerant JSON helpers. Third-party APIs (Dokploy, Pangolin) change shape between
/// releases, so integrations search for objects by a key they must have instead of
/// binding to fixed DTOs.
/// </summary>
public static class JsonWalk
{
    /// <summary>All objects anywhere in the tree that contain <paramref name="requiredKey"/>.</summary>
    public static IEnumerable<JsonObject> FindObjects(JsonNode? node, string requiredKey)
    {
        switch (node)
        {
            case JsonObject obj:
                if (obj.ContainsKey(requiredKey)) yield return obj;
                foreach (var (_, child) in obj)
                    foreach (var found in FindObjects(child, requiredKey)) yield return found;
                break;
            case JsonArray arr:
                foreach (var child in arr)
                    foreach (var found in FindObjects(child, requiredKey)) yield return found;
                break;
        }
    }

    public static string? Str(this JsonObject o, string key)
    {
        if (!o.TryGetPropertyValue(key, out var v) || v is null) return null;
        return v is JsonValue jv ? jv.ToString() : v.ToJsonString();
    }

    public static bool? Bool(this JsonObject o, string key)
    {
        if (!o.TryGetPropertyValue(key, out var v) || v is not JsonValue jv) return null;
        if (jv.TryGetValue<bool>(out var b)) return b;
        return bool.TryParse(jv.ToString(), out b) ? b : null;
    }

    public static double? Num(string? s) =>
        double.TryParse(s, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var d)
            && !double.IsNaN(d) ? d : null;
}
