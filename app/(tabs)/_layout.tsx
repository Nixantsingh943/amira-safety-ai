import { Tabs } from 'expo-router';
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';

import { triggerSOS } from '../../utils/backgroundService';
import { useAppTheme } from '@/constants/theme';

export default function TabLayout() {
  const theme = useAppTheme();

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: theme.colors.surface,
          borderTopColor: theme.colors.border,
          borderTopWidth: 1,
          paddingBottom: 18,
          paddingTop: 8,
          height: 84,
          ...theme.shadows.tabBar,
        },
        tabBarActiveTintColor: theme.colors.brand,
        tabBarInactiveTintColor: theme.colors.tabIconDefault,
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: '600',
          marginTop: 2,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Shield',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons
              name={focused ? 'shield-checkmark' : 'shield-checkmark-outline'}
              size={22}
              color={color}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="map"
        options={{
          title: 'Map',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons
              name={focused ? 'navigate' : 'navigate-outline'}
              size={22}
              color={color}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="sos"
        options={{
          title: 'SOS',
          tabBarIcon: () => <Ionicons name="warning" size={22} color="#FFFFFF" />,
          tabBarButton: () => (
            <View style={styles.sosSlot}>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Emergency SOS trigger"
                activeOpacity={0.85}
                style={[
                  styles.sosTabButton,
                  {
                    backgroundColor: theme.colors.sos,
                    borderColor: theme.colors.borderStrong,
                  },
                  theme.shadows.sosGlow,
                ]}
                onPress={() => {
                  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                  Alert.alert(
                    '🚨 SOS Emergency',
                    'This will send your location to all guardians immediately!',
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'SEND SOS 🚨',
                        style: 'destructive',
                        onPress: () => {
                          void Haptics.notificationAsync(
                            Haptics.NotificationFeedbackType.Error
                          );
                          void triggerSOS('Manual SOS');
                        },
                      },
                    ]
                  );
                }}
              >
                <Ionicons name="alert-circle" size={22} color="#FFFFFF" />
                <Text style={styles.sosTabLabel}>SOS</Text>
              </TouchableOpacity>
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="fakecall"
        options={{
          title: 'Fake Call',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons
              name={focused ? 'call' : 'call-outline'}
              size={22}
              color={color}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: 'Guardians',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons
              name={focused ? 'people' : 'people-outline'}
              size={22}
              color={color}
            />
          ),
        }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  sosSlot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  sosTabButton: {
    width: '100%',
    minHeight: 52,
    minWidth: 56,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
    marginTop: -10,
  },
  sosTabLabel: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
    marginTop: 1,
  },
});
