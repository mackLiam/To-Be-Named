import { useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { BackButton } from '../../src/components/BackButton';
import { ProductDetail } from '../../src/components/ProductDetail';
import { Screen } from '../../src/components/Screen';
import { EmptyState, ErrorState, LoadingState } from '../../src/components/StateView';
import { useProducts } from '../../src/hooks/useProducts';
import { spacing } from '../../src/theme/tokens';

export default function ProductScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: products, loading, error, reload } = useProducts();
  const product = products.find((candidate) => candidate.id === id);

  if (product) {
    return <ProductDetail product={product} back onRefresh={reload} refreshing={loading} />;
  }
  return (
    <Screen>
      <BackButton />
      <View style={styles.message}>
        {loading ? (
          <LoadingState label="Loading this guard" />
        ) : error ? (
          <ErrorState
            title="This guard did not load."
            line="Check your connection."
            onRetry={reload}
          />
        ) : (
          <EmptyState title="This guard is not on sale" />
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({ message: { marginTop: spacing.lg } });
