<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    modelValue: boolean
    title: string
    message: string
    confirmText?: string
    confirmColor?: string
    loading?: boolean
  }>(),
  {
    confirmText: '删除',
    confirmColor: 'error',
    loading: false,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  confirm: []
}>()

function update(value: boolean): void {
  emit('update:modelValue', value)
}
</script>

<template>
  <v-dialog
    :model-value="props.modelValue"
    max-width="440"
    :persistent="props.loading"
    @update:model-value="update"
  >
    <v-card data-testid="confirm-dialog">
      <v-card-title class="text-body-1 font-weight-bold">
        {{ props.title }}
      </v-card-title>
      <v-card-text class="text-body-2">
        {{ props.message }}
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" :disabled="props.loading" @click="update(false)">
          取消
        </v-btn>
        <v-btn
          :color="props.confirmColor"
          variant="flat"
          :loading="props.loading"
          data-testid="confirm-submit"
          @click="emit('confirm')"
        >
          {{ props.confirmText }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
