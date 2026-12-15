# The app reads Convex JSON as JsonElement trees, so nothing is looked up by reflection.
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**

# Strip verbose/debug logging and redundant Kotlin runtime parameter checks in minified release builds.
-assumenosideeffects class android.util.Log {
  public static int v(...);
  public static int d(...);
  public static int i(...);
}
-assumenosideeffects class kotlin.jvm.internal.Intrinsics {
  public static void checkNotNullParameter(java.lang.Object, java.lang.String);
  public static void checkNotNullExpressionValue(java.lang.Object, java.lang.String);
  public static void checkExpressionValueIsNotNull(java.lang.Object, java.lang.String);
}
